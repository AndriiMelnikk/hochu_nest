import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Account, AccountSchema } from '../../database/schemas/account.schema';
import {
  TelegramLinkToken,
  TelegramLinkTokenSchema,
} from '../../database/schemas/telegram-link-token.schema';
import { TelegramBotClient } from './telegram-bot.client';
import { TelegramLinkService } from './telegram-link.service';
import { TelegramUpdatesService } from './telegram-updates.service';
import { TelegramBootstrapService } from './telegram-bootstrap.service';
import { TelegramWebhookController } from './telegram-webhook.controller';
import { TelegramAccountController } from './telegram-account.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Account.name, schema: AccountSchema },
      { name: TelegramLinkToken.name, schema: TelegramLinkTokenSchema },
    ]),
  ],
  controllers: [TelegramWebhookController, TelegramAccountController],
  providers: [
    TelegramBotClient,
    TelegramLinkService,
    TelegramUpdatesService,
    TelegramBootstrapService,
  ],
  exports: [TelegramBotClient, TelegramLinkService],
})
export class TelegramModule {}
