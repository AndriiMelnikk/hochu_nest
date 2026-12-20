import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request } from 'express';
import { MINUTE, RateLimit } from '../../common/rate-limit/rate-limit';
import { ClientErrorDto } from './dto/client-error.dto';
import { LogWriterService } from './log-writer.service';
import { RequestIdentityService } from './request-identity.service';
import {
  errorFingerprint,
  normalizeIp,
  pageOf,
  parseUserAgent,
  redactUrl,
  truncate,
} from './log-utils';

/** Сюди фронтенд надсилає помилки JavaScript, що сталися в браузері користувача. */
@ApiExcludeController()
@Controller('logs')
export class ClientErrorsController {
  constructor(
    private readonly writer: LogWriterService,
    private readonly identity: RequestIdentityService,
  ) {}

  @Post('client-error')
  @HttpCode(204)
  @RateLimit({ ip: { limit: 30, ttl: 10 * MINUTE } })
  report(@Body() dto: ClientErrorDto, @Req() req: Request) {
    const ua = truncate(req.headers['user-agent'], 300);
    const agent = parseUserAgent(ua);
    const page = pageOf(redactUrl(dto.page), undefined) ?? '/';
    this.writer.error({
      ts: new Date(),
      source: 'client',
      level: 'error',
      fingerprint: errorFingerprint('client', dto.kind, dto.message, dto.stack),
      message: dto.message,
      name: dto.name,
      stack: dto.stack,
      context: dto.kind,
      code: dto.digest,
      page,
      ip: normalizeIp(req.ip),
      accountId: this.identity.resolve(req, '/api/logs/client-error').accountId,
      ua,
      browser: agent.browser,
      os: agent.os,
    });
  }
}
