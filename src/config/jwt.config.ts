import { registerAs } from '@nestjs/config';

/** Значення, які колись лежали в коді як запасні: у продакшні з ними токени може підробити будь-хто. */
const PUBLIC_DEFAULTS = [
  'your-secret-key-change-in-production',
  'your-refresh-secret-key-change-in-production',
];

/** Секрет із env. Поза продакшном без нього береться локальне значення для розробки. */
function readSecret(name: string, devFallback: string): string {
  const value = process.env[name]?.trim();
  if (process.env.NODE_ENV !== 'production') return value || devFallback;
  if (!value || PUBLIC_DEFAULTS.includes(value)) {
    throw new Error(`${name} must be set to a unique secret value in production`);
  }
  return value;
}

export default registerAs('jwt', () => {
  const secret = readSecret('JWT_SECRET', 'local-dev-access-secret');
  const refreshSecret = readSecret('JWT_REFRESH_SECRET', 'local-dev-refresh-secret');
  // Однаковий секрет дозволив би використати refresh-токен як access-токен
  if (process.env.NODE_ENV === 'production' && secret === refreshSecret) {
    throw new Error('JWT_SECRET and JWT_REFRESH_SECRET must be different');
  }
  return {
    secret,
    expiresIn: process.env.JWT_EXPIRES_IN || '15m',
    refreshSecret,
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d',
  };
});
