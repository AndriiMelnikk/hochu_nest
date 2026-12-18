import { registerAs } from '@nestjs/config';

/**
 * Google Analytics 4 Data API для сторінки «Трафік» в адмінці.
 * GA_PROPERTY_ID — числовий ID ресурсу (Admin → Property details), не G-XXXX.
 * Доступ — одне з двох (OAuth має пріоритет):
 * GA_OAUTH_B64 — {client_id, client_secret, refresh_token} власника GA в base64;
 * GA_SERVICE_ACCOUNT_KEY_B64 — JSON-ключ сервісного акаунта в base64.
 * Без них ендпоінт повертає { configured: false }.
 */
export default registerAs('ga', () => ({
  propertyId: (process.env.GA_PROPERTY_ID || '').trim(),
  oauthB64: (process.env.GA_OAUTH_B64 || '').trim(),
  serviceAccountKeyB64: (process.env.GA_SERVICE_ACCOUNT_KEY_B64 || '').trim(),
  timeZone: process.env.GA_TIME_ZONE || 'Europe/Kyiv',
}));
