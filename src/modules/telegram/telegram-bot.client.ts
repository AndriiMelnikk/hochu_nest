import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export class TelegramApiError extends Error {
  constructor(
    readonly status: number,
    readonly description: string,
    readonly retryAfter?: number,
  ) {
    super(`Telegram API ${status}: ${description}`);
  }

  /** Людина заблокувала бота або видалила акаунт: писати в цей чат більше не можна. */
  get chatUnavailable(): boolean {
    return this.status === 403 || /chat not found/i.test(this.description);
  }
}

export interface TelegramChat {
  id: number;
  type: string;
  username?: string;
  first_name?: string;
}

export interface TelegramUser {
  id: number;
  username?: string;
  language_code?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: { message_id: number; chat: TelegramChat; from?: TelegramUser; text?: string };
  my_chat_member?: {
    chat: TelegramChat;
    from?: TelegramUser;
    new_chat_member: { status: string };
  };
}

interface TelegramResponse<T> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
}

export interface SendMessageOptions {
  /** Кнопка під повідомленням; Telegram приймає лише публічні адреси. */
  button?: { text: string; url: string };
}

/** Тонка обгортка над Bot API: лише ті методи, які потрібні для сповіщень. */
@Injectable()
export class TelegramBotClient {
  private readonly logger = new Logger(TelegramBotClient.name);

  constructor(private readonly config: ConfigService) {}

  get configured(): boolean {
    return Boolean(this.config.get<string>('telegram.botToken'));
  }

  sendMessage(chatId: string | number, html: string, options: SendMessageOptions = {}) {
    return this.call('sendMessage', {
      chat_id: chatId,
      text: html,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...(options.button && {
        reply_markup: { inline_keyboard: [[options.button]] },
      }),
    });
  }

  setWebhook(url: string, secretToken: string) {
    return this.call('setWebhook', {
      url,
      secret_token: secretToken,
      allowed_updates: ['message', 'my_chat_member'],
    });
  }

  deleteWebhook() {
    return this.call('deleteWebhook', {});
  }

  getUpdates(offset: number, timeoutSeconds: number, signal?: AbortSignal) {
    return this.call<TelegramUpdate[]>(
      'getUpdates',
      { offset, timeout: timeoutSeconds, allowed_updates: ['message', 'my_chat_member'] },
      { timeoutMs: (timeoutSeconds + 10) * 1000, signal },
    );
  }

  async call<T = unknown>(
    method: string,
    body: Record<string, unknown>,
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<T> {
    const token = this.config.get<string>('telegram.botToken');
    if (!token) throw new TelegramApiError(0, 'Telegram bot is not configured');

    const apiUrl = this.config.get<string>('telegram.apiUrl') ?? 'https://api.telegram.org';
    const timeout = AbortSignal.timeout(options.timeoutMs ?? 10_000);
    const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;

    const response = await fetch(`${apiUrl}/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    const data = (await response.json().catch(() => ({}))) as TelegramResponse<T>;

    if (!response.ok || !data.ok) {
      const error = new TelegramApiError(
        data.error_code ?? response.status,
        data.description ?? response.statusText,
        data.parameters?.retry_after,
      );
      // Токен у URL, тому в лог іде лише метод і відповідь Telegram
      this.logger.warn(`${method} failed: ${error.message}`);
      throw error;
    }
    return data.result as T;
  }
}
