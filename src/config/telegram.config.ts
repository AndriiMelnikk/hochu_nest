import { registerAs } from '@nestjs/config';

export type TelegramMode = 'webhook' | 'polling' | 'off';

/**
 * Бот сповіщень. Режим вмикається лише явно, щоб локальний запуск із бойовим токеном
 * не перехопив оновлення в продакшну: webhook — для сервера, polling — для розробки з тестовим ботом.
 */
export default registerAs('telegram', () => {
  const mode = (process.env.TELEGRAM_MODE || 'off').trim().toLowerCase();
  return {
    botToken: process.env.TELEGRAM_BOT_TOKEN?.trim() || '',
    botUsername: (process.env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, ''),
    mode: (['webhook', 'polling'].includes(mode) ? mode : 'off') as TelegramMode,
    webhookUrl: process.env.TELEGRAM_WEBHOOK_URL?.trim() || '',
    webhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET?.trim() || '',
    apiUrl: (process.env.TELEGRAM_API_URL || 'https://api.telegram.org').replace(/\/$/, ''),
    linkTokenTtlMinutes: 15,
  };
});
