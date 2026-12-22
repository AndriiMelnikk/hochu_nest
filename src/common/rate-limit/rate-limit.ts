import {
  applyDecorators,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle, Throttle, ThrottlerGuard, ThrottlerModuleOptions } from '@nestjs/throttler';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

type RateLimitRequest = {
  ip?: string;
  user?: { id?: string };
  body?: { email?: unknown };
  query?: { lang?: unknown };
  headers: Record<string, string | string[] | undefined>;
};

function emailOf(req: RateLimitRequest): string {
  const email = req.body?.email;
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

/**
 * Два лічильники: `ip` (усі запити з адреси) та `account` (адреса + email із тіла),
 * щоб перебір паролів до одного акаунта зупинявся раніше, ніж блокується вся адреса.
 * Ліміти задає декоратор `@RateLimit` на конкретних маршрутах, глобального ліміту немає:
 * Next-сервер ходить до API з 127.0.0.1 від імені всіх користувачів.
 */
export const RATE_LIMIT_OPTIONS: ThrottlerModuleOptions = {
  throttlers: [
    {
      name: 'ip',
      ttl: 15 * MINUTE,
      limit: 100,
      // Для входу — адреса; там, де користувача вже впізнано, — його акаунт,
      // щоб сусіди за спільною адресою (мобільний оператор, офіс) не заважали одне одному
      getTracker: (req) => {
        const { user, ip } = req as RateLimitRequest;
        return user?.id ? `account:${user.id}` : (ip ?? '');
      },
    },
    {
      name: 'account',
      ttl: 15 * MINUTE,
      limit: 10,
      getTracker: (req) => `${(req as RateLimitRequest).ip}:${emailOf(req as RateLimitRequest)}`,
    },
  ],
};

const MESSAGES = {
  uk: 'Забагато спроб. Спробуйте пізніше.',
  en: 'Too many attempts. Please try again later.',
};

@Injectable()
export class RateLimitGuard extends ThrottlerGuard {
  // eslint-disable-next-line @typescript-eslint/require-await
  protected async throwThrottlingException(context: ExecutionContext): Promise<void> {
    const req = context.switchToHttp().getRequest<RateLimitRequest>();
    const fromQuery = req.query?.lang;
    const fromHeader = req.headers['accept-language'];
    const lang = typeof fromQuery === 'string' ? fromQuery : String(fromHeader ?? '');
    throw new HttpException(
      {
        message: MESSAGES[lang.toLowerCase().startsWith('en') ? 'en' : 'uk'],
        code: 'TOO_MANY_REQUESTS',
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}

type Limit = { limit: number; ttl: number };

/**
 * Обмежує частоту запитів до маршруту: з IP (або з акаунта, якщо декоратор стоїть вище за
 * `@UseGuards(JwtAuthGuard)`) і, якщо задано, з IP для конкретного email.
 */
export function RateLimit(limits: { ip: Limit; account?: Limit }) {
  const { ip, account } = limits;
  return applyDecorators(
    UseGuards(RateLimitGuard),
    Throttle(account ? { ip, account } : { ip }),
    ...(account ? [] : [SkipThrottle({ account: true })]),
  );
}
