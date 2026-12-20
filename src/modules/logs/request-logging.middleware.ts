import { Injectable, NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import { LogWriterService } from './log-writer.service';
import { RequestIdentityService } from './request-identity.service';
import { securityEventFor } from './security-events';
import {
  fingerprintOf,
  isLoopback,
  normalizeIp,
  normalizeMessage,
  normalizePath,
  pageOf,
  parseUserAgent,
  redactUrl,
  truncate,
} from './log-utils';

/** Що глобальний фільтр помилок залишає в `res.locals` для журналу. */
export interface LoggedError {
  code?: string;
  message?: string;
  name?: string;
  stack?: string;
}

type LoggedRequest = Request & { admin?: { login?: string } };

/** Не пишемо: перегляд самих логів в адмінці (інакше кожне оновлення сторінки додає записи). */
const SKIP = /^\/api\/admin\/logs(\/|\?|$)/;

/** Статус для з'єднань, які клієнт закрив до відповіді (як у nginx). */
const CLIENT_CLOSED = 499;

const field = (body: Record<string, unknown> | undefined, key: string, max = 120) => {
  const value = body?.[key];
  return typeof value === 'string' ? truncate(value.trim().toLowerCase(), max) : undefined;
};

/**
 * Записує кожен запит до API після відповіді: маршрут, статус, час, IP, акаунт, сторінку,
 * браузер, помилку. Підключається в main.ts через `app.use`, тому бачить і запити повз
 * маршрути (сканери, 404) та відхилені guard'ами (401, 403, 429).
 */
@Injectable()
export class RequestLoggingMiddleware implements NestMiddleware {
  constructor(
    private readonly writer: LogWriterService,
    private readonly identity: RequestIdentityService,
  ) {}

  use(req: Request, res: Response, next: NextFunction) {
    if (req.method === 'OPTIONS' || SKIP.test(req.originalUrl)) return next();

    const started = process.hrtime.bigint();
    const requestId = randomUUID();
    res.locals.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    let recorded = false;
    const record = (aborted: boolean) => {
      if (recorded) return;
      recorded = true;
      try {
        this.record(req as LoggedRequest, res, started, requestId, aborted);
      } catch (error) {
        process.stderr.write(`[RequestLogging] ${(error as Error).message}\n`);
      }
    };
    res.once('finish', () => record(false));
    res.once('close', () => record(!res.writableFinished));
    next();
  }

  private record(
    req: LoggedRequest,
    res: Response,
    started: bigint,
    requestId: string,
    aborted: boolean,
  ) {
    const ts = new Date();
    const durationMs = Number((process.hrtime.bigint() - started) / 1_000_000n);
    const status = aborted ? CLIENT_CLOSED : res.statusCode;
    const method = req.method;
    // Express кладе сюди маршрут, що спрацював; для 404 його немає
    const matched = (req.route as { path?: unknown } | undefined)?.path;
    const route = typeof matched === 'string' ? matched : normalizePath(req.originalUrl);
    const body = req.body as Record<string, unknown> | undefined;
    const ip = normalizeIp(req.ip ?? req.socket.remoteAddress);
    const ua = truncate(req.headers['user-agent'], 300);
    const agent = parseUserAgent(ua);
    const kind = isLoopback(ip) ? 'server' : agent.kind;
    const { accountId, forged } = this.identity.resolve(req, route);
    const admin = req.admin?.login;
    const page = pageOf(req.headers['x-page'], req.headers.referer);
    const error = res.locals.logError as LoggedError | undefined;

    let fingerprint: string | undefined;
    if (status >= 500) {
      const message = error?.message || `HTTP ${status}`;
      fingerprint = fingerprintOf(['http', method, route, error?.name, normalizeMessage(message)]);
      this.writer.error({
        ts,
        source: 'http',
        level: 'error',
        fingerprint,
        message: truncate(message, 1000)!,
        name: error?.name,
        stack: truncate(error?.stack, 8000),
        code: error?.code,
        status,
        method,
        route,
        path: redactUrl(req.originalUrl),
        page,
        ip,
        accountId,
        admin,
        ua,
        browser: agent.browser,
        os: agent.os,
        requestId,
      });
    }

    this.writer.request({
      ts,
      requestId,
      method,
      route,
      path: redactUrl(req.originalUrl),
      status,
      durationMs,
      ip,
      kind,
      accountId,
      admin,
      page,
      ua,
      browser: agent.browser,
      os: agent.os,
      device: agent.device,
      errorCode: status >= 400 ? truncate(error?.code, 80) : undefined,
      errorMessage: status >= 400 ? truncate(error?.message, 300) : undefined,
      fingerprint,
    });

    const type = securityEventFor({ method, route, status, forgedToken: forged });
    if (type) {
      this.writer.securityEvent({
        ts,
        type,
        ip,
        accountId,
        email: field(body, 'email'),
        admin: admin ?? (type.startsWith('admin_login') ? field(body, 'login', 64) : undefined),
        method,
        route,
        status,
        reason: status >= 400 ? truncate(error?.message, 200) : undefined,
        ua,
        requestId,
      });
    }
  }
}

