import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Logger,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiExcludeController } from '@nestjs/swagger';
import { timingSafeEqual } from 'crypto';
import type { TelegramUpdate } from './telegram-bot.client';
import { TelegramUpdatesService } from './telegram-updates.service';

function sameSecret(expected: string, received?: string): boolean {
  if (!expected || !received) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Сюди Telegram надсилає оновлення бота; справжність перевіряється секретом із setWebhook. */
@ApiExcludeController()
@Controller('telegram')
export class TelegramWebhookController {
  private readonly logger = new Logger(TelegramWebhookController.name);

  constructor(
    private readonly updates: TelegramUpdatesService,
    private readonly config: ConfigService,
  ) {}

  @Post('webhook')
  @HttpCode(200)
  async receive(
    @Headers('x-telegram-bot-api-secret-token') secret: string | undefined,
    @Body() update: TelegramUpdate,
  ) {
    if (!sameSecret(this.config.get<string>('telegram.webhookSecret') ?? '', secret)) {
      throw new UnauthorizedException();
    }
    try {
      await this.updates.handle(update);
    } catch (error) {
      // Інакше Telegram повторюватиме те саме оновлення
      this.logger.error('Failed to handle a Telegram update', error as Error);
    }
    return { ok: true };
  }
}
