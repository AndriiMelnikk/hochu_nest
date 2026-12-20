import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TelegramBotClient } from './telegram-bot.client';
import { TelegramUpdatesService } from './telegram-updates.service';

/** Під час старту реєструє webhook (сервер) або запускає опитування (локальна розробка). */
@Injectable()
export class TelegramBootstrapService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(TelegramBootstrapService.name);
  private polling?: AbortController;

  constructor(
    private readonly config: ConfigService,
    private readonly bot: TelegramBotClient,
    private readonly updates: TelegramUpdatesService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const mode = this.config.get<string>('telegram.mode');
    if (mode === 'off') return;
    if (!this.bot.configured || !this.config.get<string>('telegram.botUsername')) {
      this.logger.error(
        'TELEGRAM_MODE is set, but TELEGRAM_BOT_TOKEN or TELEGRAM_BOT_USERNAME is missing',
      );
      return;
    }

    try {
      if (mode === 'webhook') await this.registerWebhook();
      if (mode === 'polling') await this.startPolling();
    } catch (error) {
      // Без бота сайт працює далі, лише без Telegram
      this.logger.error(`Telegram setup failed: ${(error as Error).message}`);
    }
  }

  onApplicationShutdown(): void {
    this.polling?.abort();
  }

  private async registerWebhook(): Promise<void> {
    const url = this.config.get<string>('telegram.webhookUrl');
    const secret = this.config.get<string>('telegram.webhookSecret');
    if (!url || !secret || !/^[A-Za-z0-9_-]{16,256}$/.test(secret)) {
      this.logger.error(
        'Webhook mode needs TELEGRAM_WEBHOOK_URL and TELEGRAM_WEBHOOK_SECRET (16+ chars: A-Z, a-z, 0-9, _ or -)',
      );
      return;
    }
    await this.bot.setWebhook(url, secret);
    this.logger.log('Telegram webhook registered');
  }

  private async startPolling(): Promise<void> {
    await this.bot.deleteWebhook();
    this.polling = new AbortController();
    const { signal } = this.polling;
    this.logger.log('Telegram polling started');

    void (async () => {
      let offset = 0;
      while (!signal.aborted) {
        try {
          const updates = await this.bot.getUpdates(offset, 25, signal);
          for (const update of updates) {
            offset = update.update_id + 1;
            await this.updates.handle(update).catch((error: Error) => {
              this.logger.error(`Failed to handle a Telegram update: ${error.message}`);
            });
          }
        } catch {
          if (!signal.aborted) await new Promise((resolve) => setTimeout(resolve, 5000));
        }
      }
    })();
  }
}
