/** Скільки днів MongoDB зберігає записи (TTL-індекси), далі видаляє сама. */
export const REQUEST_LOG_TTL_DAYS = 14;
export const ERROR_LOG_TTL_DAYS = 30;
export const SECURITY_EVENT_TTL_DAYS = 90;

const DAY_SECONDS = 24 * 60 * 60;
export const ttlSeconds = (days: number) => days * DAY_SECONDS;

/** Хто зробив запит: браузер користувача, сервер сайту (SSR, адмін-проксі), бот чи скрипт. */
export const CLIENT_KINDS = ['web', 'server', 'bot', 'tool'] as const;
export type ClientKind = (typeof CLIENT_KINDS)[number];

export const ERROR_SOURCES = ['http', 'app', 'client'] as const;
export type ErrorSource = (typeof ERROR_SOURCES)[number];

export const SECURITY_EVENT_TYPES = [
  'login_failed',
  'login_success',
  'google_login_failed',
  'account_created',
  'password_reset_requested',
  'password_reset',
  'password_reset_failed',
  'admin_login',
  'admin_login_failed',
  'admin_forbidden',
  'rate_limited',
  'invalid_token',
  'webhook_rejected',
] as const;
export type SecurityEventType = (typeof SECURITY_EVENT_TYPES)[number];
