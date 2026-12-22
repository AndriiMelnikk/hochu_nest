import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomBytes } from 'crypto';
import { Model, Types } from 'mongoose';
import { I18nService } from 'nestjs-i18n';
import { Account, AccountDocument } from '../../database/schemas/account.schema';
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

  async createLinkToken(accountId: string): Promise<TelegramLinkTokenResponse> {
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
    const owner = new Types.ObjectId(accountId);

    // Старі коди цього акаунта більше не потрібні: діє лише останнє посилання
    await this.tokenModel.deleteMany({ accountId: owner }).exec();
    await this.tokenModel.create({ accountId: owner, tokenHash: hashToken(token), expiresAt });

    const bot = this.config.get<string>('telegram.botUsername');
    return {
      token,
      deepLink: `https://t.me/${bot}?start=${token}`,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * Підключає чат за кодом. Код спрацьовує один раз; якщо чат уже був прив'язаний
   * до іншого акаунта, він переходить до нового власника коду.
   */
  async linkByToken(
    token: string,
    chat: { id: number | string; username?: string | null },
  ): Promise<AccountDocument | null> {
    const consumed = await this.tokenModel
      .findOneAndDelete({ tokenHash: hashToken(token), expiresAt: { $gt: new Date() } })
      .exec();
    if (!consumed) return null;

    const chatId = String(chat.id);
    await this.accountModel
      .updateMany(
        { 'telegram.chatId': chatId, _id: { $ne: consumed.accountId } },
        { $unset: { telegram: '' } },
      )
      .exec();

    return this.accountModel
      .findByIdAndUpdate(
        consumed.accountId,
        { telegram: { chatId, username: chat.username ?? null, linkedAt: new Date() } },
        { returnDocument: 'after' },
      )
      .exec();
  }

  async unlink(accountId: string): Promise<TelegramLinkStatus> {
    await this.accountModel.updateOne({ _id: accountId }, { $unset: { telegram: '' } }).exec();
    return this.getStatus(accountId);
  }

  /** Відв'язує всі акаунти цього чату: людина зупинила або заблокувала бота. */
  async unlinkChat(chatId: number | string): Promise<number> {
    const result = await this.accountModel
      .updateMany({ 'telegram.chatId': String(chatId) }, { $unset: { telegram: '' } })
      .exec();
    if (result.modifiedCount > 0) {
      this.logger.log(`Telegram chat unlinked from ${result.modifiedCount} account(s)`);
    }
    return result.modifiedCount;
  }
}
