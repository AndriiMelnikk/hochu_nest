import { Injectable, Logger, OnApplicationShutdown, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { I18nService } from 'nestjs-i18n';
import { NotificationChannel } from '../../../database/enums/notification-category.enum';
import { MailService } from '../../mail/mail.service';
import { TelegramApiError, TelegramBotClient } from '../../telegram/telegram-bot.client';
import { formatNotification, isPublicUrl } from '../../telegram/telegram-format';
import { TelegramLinkService } from '../../telegram/telegram-link.service';

export interface DeliveryJob {
  accountId: string;
  channels: NotificationChannel[];
  email?: string;
  telegramChatId?: string;
  title: string;
  message: string;
  link: string;
  lang: string;
  /** Оформлене повідомлення для Telegram; без нього йдуть заголовок і текст. */
  telegram?: { html: string; button: string };
}

type ExternalChannel = NotificationChannel.EMAIL | NotificationChannel.TELEGRAM;

/** Скільки листів і повідомлень у Telegram одна людина може отримати за годину. */
const HOURLY_LIMITS: Record<ExternalChannel, number> = {
  [NotificationChannel.EMAIL]: 20,
  [NotificationChannel.TELEGRAM]: 60,
};
const HOUR_MS = 60 * 60 * 1000;
const CONCURRENCY = 4;
const MAX_QUEUE = 10_000;
/** Telegram дозволяє ботові ~30 повідомлень на секунду; тримаємо запас. */
const TELEGRAM_GAP_MS = 40;

/**
 * Фонова доставка пошти й Telegram: дія користувача не чекає на розсилку,
 * а розсилка новому запиту на сотні продавців не впирається в ліміти Telegram.
 * Черга в пам'яті: під час перезапуску ще не надіслане губиться, сповіщення в додатку лишаються.
 */
@Injectable()
export class NotificationDeliveryService implements OnApplicationShutdown {
  private readonly logger = new Logger(NotificationDeliveryService.name);
  private readonly queue: DeliveryJob[] = [];
  private readonly sent = new Map<string, number[]>();
  private active = 0;
  private nextTelegramAt = 0;
  private idleWaiters: Array<() => void> = [];

  constructor(
    private readonly config: ConfigService,
    private readonly i18n: I18nService,
    @Optional() private readonly mail?: MailService,
    @Optional() private readonly telegram?: TelegramBotClient,
    @Optional() private readonly telegramLinks?: TelegramLinkService,
  ) {}

  enqueue(job: DeliveryJob): void {
    if (this.queue.length >= MAX_QUEUE) {
      this.logger.warn('Notification delivery queue is full, dropping a job');
      return;
    }
    this.queue.push(job);
    this.pump();
  }

  /** Чекає, поки черга спорожніє (для тестів і зупинки сервера). */
  whenIdle(): Promise<void> {
    if (this.active === 0 && this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.race([this.whenIdle(), new Promise((resolve) => setTimeout(resolve, 5000))]);
  }

  private pump(): void {
    while (this.active < CONCURRENCY && this.queue.length > 0) {
      const job = this.queue.shift()!;
      this.active++;
      void this.deliver(job).finally(() => {
        this.active--;
        this.pump();
        if (this.active === 0 && this.queue.length === 0) {
          this.idleWaiters.splice(0).forEach((resolve) => resolve());
        }
      });
    }
  }

  private async deliver(job: DeliveryJob): Promise<void> {
    if (job.channels.includes(NotificationChannel.EMAIL) && job.email) {
      await this.sendEmail(job);
    }
    if (job.channels.includes(NotificationChannel.TELEGRAM) && job.telegramChatId) {
      await this.sendTelegram(job);
    }
  }

  private async sendEmail(job: DeliveryJob): Promise<void> {
    if (!this.mail || !this.allow(NotificationChannel.EMAIL, job.accountId)) return;
    try {
      await this.mail.sendNotificationEmail(job.email!, {
        title: job.title,
        message: job.message,
        link: job.link,
        lang: job.lang,
      });
    } catch (error) {
      this.logger.error(`Notification email failed: ${(error as Error).message}`);
    }
  }

  private async sendTelegram(job: DeliveryJob, retry = true): Promise<void> {
    if (!this.telegram?.configured) return;
    if (retry && !this.allow(NotificationChannel.TELEGRAM, job.accountId)) return;

    const frontendUrl = this.config.get<string>('app.frontendUrl') ?? '';
    const url = `${frontendUrl}${job.link ?? ''}`;
    let text = job.telegram?.html ?? formatNotification(job.title, job.message);
    const buttonText: string =
      job.telegram?.button ?? this.i18n.t('common.telegram.open_button', { lang: job.lang });
    const button = isPublicUrl(url) ? { text: buttonText, url } : undefined;
    if (!button && job.link) text += `\n${url}`;

    await this.waitForTelegramSlot();
    try {
      await this.telegram.sendMessage(job.telegramChatId!, text, { button });
    } catch (error) {
      if (!(error instanceof TelegramApiError)) {
        this.logger.error(`Telegram notification failed: ${(error as Error).message}`);
        return;
      }
      if (error.chatUnavailable) {
        await this.telegramLinks?.unlinkChat(job.telegramChatId!);
        return;
      }
      if (error.status === 429 && retry) {
        await new Promise((resolve) => setTimeout(resolve, (error.retryAfter ?? 1) * 1000));
        return this.sendTelegram(job, false);
      }
      this.logger.warn(`Telegram notification was not delivered: ${error.message}`);
    }
  }

  private async waitForTelegramSlot(): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.nextTelegramAt);
    this.nextTelegramAt = at + TELEGRAM_GAP_MS;
    if (at > now) await new Promise((resolve) => setTimeout(resolve, at - now));
  }

  /** Ліміт на одержувача, а не на весь сайт: інакше розсилка одним людям з'їдала ліміт іншим. */
  private allow(channel: ExternalChannel, accountId: string): boolean {
    const key = `${channel}:${accountId}`;
    const now = Date.now();
    const recent = (this.sent.get(key) ?? []).filter((time) => now - time < HOUR_MS);
    if (recent.length >= HOURLY_LIMITS[channel]) {
      this.sent.set(key, recent);
      return false;
    }
    recent.push(now);
    this.sent.set(key, recent);
    if (this.sent.size > 50_000) this.forgetOld(now);
    return true;
  }

  private forgetOld(now: number): void {
    for (const [key, times] of this.sent) {
      if (times.every((time) => now - time >= HOUR_MS)) this.sent.delete(key);
    }
  }
}
