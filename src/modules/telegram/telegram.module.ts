import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Account, AccountSchema } from '../../database/schemas/account.schema';
import {
  TelegramLinkToken,
  TelegramLinkTokenSchema,
} from '../../database/schemas/telegram-link-token.schema';
import { AdminUser, AdminUserSchema } from '../../database/schemas/admin-user.schema';
import { AdminRoleEntity, AdminRoleSchema } from '../../database/schemas/admin-role.schema';
import { Profile, ProfileSchema } from '../../database/schemas/profile.schema';
import {
  RequestSubscription,
  RequestSubscriptionSchema,
} from '../../database/schemas/request-subscription.schema';
import { AdminTelegramNotifier } from './admin-telegram-notifier.service';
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
      { name: Profile.name, schema: ProfileSchema },
      { name: RequestSubscription.name, schema: RequestSubscriptionSchema },
      { name: AdminUser.name, schema: AdminUserSchema },
      { name: AdminRoleEntity.name, schema: AdminRoleSchema },
    ]),
  ],
  controllers: [TelegramWebhookController, TelegramAccountController],
  providers: [
    TelegramBotClient,
    TelegramLinkService,
    TelegramUpdatesService,
    TelegramBootstrapService,
    AdminTelegramNotifier,
  ],
  exports: [TelegramBotClient, TelegramLinkService, AdminTelegramNotifier],
})
export class TelegramModule {}
