import type { SecurityEventType } from './logs.constants';

export interface SecurityInput {
  method: string;
  route: string;
  status: number;
  /** Bearer-токен є, але його підпис не збігся з нашим секретом. */
  forgedToken: boolean;
}

/**
 * Подія безпеки за результатом запиту. Визначається тут, в одному місці, за маршрутом і статусом,
 * тому сервіси авторизації нічого не знають про журнал.
 */
export function securityEventFor(input: SecurityInput): SecurityEventType | null {
  const { method, route, status } = input;
  const ok = status >= 200 && status < 300;
  const post = method === 'POST';

  if (post && route === '/api/admin/auth/login') {
    if (ok) return 'admin_login';
    if (status === 401 || status === 429) return 'admin_login_failed';
  }
  if (status === 429) return 'rate_limited';

  if (post && route === '/api/auth/login') {
    if (ok) return 'login_success';
    if (status === 401) return 'login_failed';
  }
  if (post && route === '/api/auth/google' && status >= 400 && status < 500) {
    return 'google_login_failed';
  }
  if (post && route === '/api/auth/register' && ok) return 'account_created';
  if (post && route === '/api/auth/forgot-password' && ok) return 'password_reset_requested';
  if (post && route === '/api/auth/reset-password') {
    if (ok) return 'password_reset';
    if (status >= 400 && status < 500) return 'password_reset_failed';
  }
  if (status === 403 && route.startsWith('/api/admin/')) return 'admin_forbidden';
  if (status === 401 && route === '/api/telegram/webhook') return 'webhook_rejected';
  if (input.forgedToken && !route.startsWith('/api/admin/')) return 'invalid_token';
  return null;
}
