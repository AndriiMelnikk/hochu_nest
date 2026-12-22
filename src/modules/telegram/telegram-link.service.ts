import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomBytes } from 'crypto';
import { Model, Types } from 'mongoose';
import { I18nService } from 'nestjs-i18n';
import { Account, AccountDocument } from '../../database/schemas/account.schema';
import { AdminUser, AdminUserDocument } from '../../database/schemas/admin-user.schema';
import { Profile, ProfileDocument } from '../../database/schemas/profile.schema';
import {
  RequestSubscription,
  RequestSubscriptionDocument,
} from '../../database/schemas/request-subscription.schema';
import { defaultNotificationPreferences } from '../../database/schemas/notification-preferences.schema';
import { NotificationChannel } from '../../database/enums/notification-category.enum';
import {
  TelegramLinkToken,
  TelegramLinkTokenDocument,
} from '../../database/schemas/telegram-link-token.schema';
import { requestLocale } from '../../common/utils/locale.util';

export interface TelegramLinkStatus {
  /** Чи налаштований бот на сервері: без нього підключення неможливе. */
  available: boolean;
  linked: boolean;
  telegramChatId: string | null;
  telegramUsername: string | null;
  linkedAt: string | null;
}

export interface TelegramLinkTokenResponse {
  token: string;
  deepLink: string;
  expiresAt: string;
}

/** Кого підключив код: користувача сайту чи співробітника адмінки. `label` — пошта або логін. */
export interface TelegramLinkResult {
  kind: 'account' | 'admin';
  label: string;
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Прив'язка чату з ботом до акаунта: разовий код із налаштувань → /start у боті. */
@Injectable()
export class TelegramLinkService {
  private readonly logger = new Logger(TelegramLinkService.name);

  constructor(
    @InjectModel(Account.name) private readonly accountModel: Model<AccountDocument>,
    @InjectModel(TelegramLinkToken.name)
    private readonly tokenModel: Model<TelegramLinkTokenDocument>,
    private readonly config: ConfigService,
    private readonly i18n: I18nService,
    @InjectModel(Profile.name) private readonly profileModel: Model<ProfileDocument>,
    @InjectModel(RequestSubscription.name)
    private readonly subscriptionModel: Model<RequestSubscriptionDocument>,
    @InjectModel(AdminUser.name) private readonly adminModel: Model<AdminUserDocument>,
  ) {}

  get available(): boolean {
    return (
      Boolean(this.config.get<string>('telegram.botToken')) &&
      Boolean(this.config.get<string>('telegram.botUsername')) &&
      this.config.get<string>('telegram.mode') !== 'off'
    );
  }

  async getStatus(accountId: string): Promise<TelegramLinkStatus> {
    const account = await this.accountModel.findById(accountId).select('telegram').lean().exec();
    const telegram = account?.telegram;
    return {
      available: this.available,
      linked: Boolean(telegram?.chatId),
      telegramChatId: telegram?.chatId ?? null,
      telegramUsername: telegram?.username ?? null,
      linkedAt: telegram?.linkedAt ? new Date(telegram.linkedAt).toISOString() : null,
    };
  }

  createLinkToken(accountId: string): Promise<TelegramLinkTokenResponse> {
    return this.issueToken({ accountId: new Types.ObjectId(accountId) });
  }

  private async issueToken(
    owner: { accountId: Types.ObjectId } | { adminUserId: Types.ObjectId },
  ): Promise<TelegramLinkTokenResponse> {
    if (!this.available) {
      throw new ServiceUnavailableException({
        message: this.i18n.t('common.telegram.not_configured', { lang: requestLocale() }),
        code: 'TELEGRAM_NOT_CONFIGURED',
      });
    }

    // 24 байти → 32 символи [A-Za-z0-9_-]: вкладається в обмеження /start (64 символи)
    const token = randomBytes(24).toString('base64url');
    const ttlMinutes = this.config.get<number>('telegram.linkTokenTtlMinutes') ?? 15;
    const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);

    // Старі коди цього власника більше не потрібні: діє лише останнє посилання
    await this.tokenModel.deleteMany(owner).exec();
    await this.tokenModel.create({ ...owner, tokenHash: hashToken(token), expiresAt });

    const bot = this.config.get<string>('telegram.botUsername');
    return {
      token,
      deepLink: `https://t.me/${bot}?start=${token}`,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * Підключає чат за кодом. Код спрацьовує один раз; якщо чат уже був прив'язаний
   * до іншого акаунта, він переходить до нового власника коду. Один чат може водночас
   * належати акаунту сайту й співробітнику адмінки: це дві незалежні прив'язки.
   */
  async linkByToken(
    token: string,
    chat: { id: number | string; username?: string | null },
  ): Promise<TelegramLinkResult | null> {
    const consumed = await this.tokenModel
      .findOneAndDelete({ tokenHash: hashToken(token), expiresAt: { $gt: new Date() } })
      .exec();
    if (!consumed) return null;

    const chatId = String(chat.id);
    const telegram = { chatId, username: chat.username ?? null, linkedAt: new Date() };

    if (consumed.adminUserId) {
      await this.adminModel
        .updateMany(
          { 'telegram.chatId': chatId, _id: { $ne: consumed.adminUserId } },
          { $unset: { telegram: '' } },
        )
        .exec();
      const admin = await this.adminModel
        .findByIdAndUpdate(consumed.adminUserId, { telegram }, { returnDocument: 'after' })
        .exec();
      return admin ? { kind: 'admin', label: admin.login } : null;
    }

    await this.accountModel
      .updateMany(
        { 'telegram.chatId': chatId, _id: { $ne: consumed.accountId } },
        { $unset: { telegram: '' } },
      )
      .exec();
    const account = await this.accountModel
      .findByIdAndUpdate(consumed.accountId, { telegram }, { returnDocument: 'after' })
      .exec();
    if (!account) return null;

    await this.enableTelegramChannel(account._id);
    return { kind: 'account', label: account.email };
  }

  /**
   * Підключення бота саме по собі нічого не надсилало: канал Telegram треба було ще
   * ввімкнути окремим перемикачем у кожному профілі. Тепер після підключення він одразу
   * додається до всіх увімкнених тем і підписок; вимкнути можна в налаштуваннях.
   */
  private async enableTelegramChannel(accountId: Types.ObjectId): Promise<void> {
    const profiles = await this.profileModel.find({ accountId }).exec();
    for (const profile of profiles) {
      const stored = (profile.toObject().notificationPreferences ?? {}) as unknown as Record<
        string,
        { enabled?: boolean; channels?: NotificationChannel[] } | undefined
      >;
      const preferences = defaultNotificationPreferences() as unknown as Record<
        string,
        { enabled: boolean; channels: NotificationChannel[] }
      >;
      for (const key of Object.keys(preferences)) {
        const entry = { ...preferences[key], ...stored[key] };
        if (entry.enabled && !entry.channels.includes(NotificationChannel.TELEGRAM)) {
          entry.channels = [...entry.channels, NotificationChannel.TELEGRAM];
        }
        preferences[key] = entry;
      }
      profile.set('notificationPreferences', preferences);
      await profile.save();
    }

    await this.subscriptionModel
      .updateMany(
        { sellerProfileId: { $in: profiles.map((profile) => profile._id) }, enabled: true },
        { $addToSet: { channels: NotificationChannel.TELEGRAM } },
      )
      .exec();
  }

  async getAdminStatus(adminUserId: string): Promise<TelegramLinkStatus> {
    const admin = await this.adminModel.findById(adminUserId).select('telegram').lean().exec();
    const telegram = admin?.telegram;
    return {
      available: this.available,
      linked: Boolean(telegram?.chatId),
      telegramChatId: telegram?.chatId ?? null,
      telegramUsername: telegram?.username ?? null,
      linkedAt: telegram?.linkedAt ? new Date(telegram.linkedAt).toISOString() : null,
    };
  }

  createAdminLinkToken(adminUserId: string): Promise<TelegramLinkTokenResponse> {
    return this.issueToken({ adminUserId: new Types.ObjectId(adminUserId) });
  }

  async unlinkAdmin(adminUserId: string): Promise<TelegramLinkStatus> {
    await this.adminModel.updateOne({ _id: adminUserId }, { $unset: { telegram: '' } }).exec();
    return this.getAdminStatus(adminUserId);
  }

  async unlink(accountId: string): Promise<TelegramLinkStatus> {
    await this.accountModel.updateOne({ _id: accountId }, { $unset: { telegram: '' } }).exec();
    return this.getStatus(accountId);
  }

  /** Відв'язує цей чат і від акаунтів сайту, і від адмінки: людина зупинила або заблокувала бота. */
  async unlinkChat(chatId: number | string): Promise<number> {
    const filter = { 'telegram.chatId': String(chatId) };
    const [accounts, admins] = await Promise.all([
      this.accountModel.updateMany(filter, { $unset: { telegram: '' } }).exec(),
      this.adminModel.updateMany(filter, { $unset: { telegram: '' } }).exec(),
    ]);
    const count = accounts.modifiedCount + admins.modifiedCount;
    if (count > 0) {
      this.logger.log(`Telegram chat unlinked from ${count} account(s)`);
    }
    return count;
  }
}
