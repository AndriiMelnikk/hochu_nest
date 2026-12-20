import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Types } from 'mongoose';
import type { Request } from 'express';

export interface RequestIdentity {
  accountId?: Types.ObjectId;
  /** Токен підписаний не нашим секретом: ознака підробки. */
  forged: boolean;
}

type IdentifiedRequest = Request & { user?: { id?: string } };

const FORGED_ERRORS = new Set(['invalid signature', 'invalid algorithm']);

/**
 * Хто зробив запит. На захищених маршрутах акаунт уже знайшов JwtAuthGuard (`req.user`);
 * на публічних підпис токена перевіряється тут. Прострочений, але справжній токен
 * теж вказує на акаунт, тож термін дії для журналу не важливий.
 */
@Injectable()
export class RequestIdentityService {
  private readonly jwt = new JwtService({});

  constructor(private readonly config: ConfigService) {}

  resolve(req: IdentifiedRequest, route: string): RequestIdentity {
    const fromGuard = req.user?.id;
    if (fromGuard && Types.ObjectId.isValid(fromGuard)) {
      return { accountId: new Types.ObjectId(fromGuard), forged: false };
    }
    // Адмін-API має власні токени з іншим секретом; співробітника визначає AdminGuard
    if (route.startsWith('/api/admin/')) return { forged: false };

    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !token || token === 'undefined' || token === 'null') {
      return { forged: false };
    }
    try {
      const payload = this.jwt.verify<{ sub?: string }>(token, {
        secret: this.config.get<string>('jwt.secret'),
        ignoreExpiration: true,
      });
      return payload.sub && Types.ObjectId.isValid(payload.sub)
        ? { accountId: new Types.ObjectId(payload.sub), forged: false }
        : { forged: false };
    } catch (error) {
      return { forged: FORGED_ERRORS.has((error as Error).message) };
    }
  }
}
