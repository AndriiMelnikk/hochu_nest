import { Injectable, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Profile, ProfileDocument } from '../../../database/schemas/profile.schema';
import { Account, AccountDocument } from '../../../database/schemas/account.schema';
import {
  Notification,
  NotificationDocument,
  NotificationMetadata,
} from '../../../database/schemas/notification.schema';
import {
  NotificationCategory,
  NotificationChannel,
} from '../../../database/enums/notification-category.enum';
import { NotificationType } from '../../../database/schemas/notification.schema';
import { CategoryPreference } from '../../../database/schemas/notification-preferences.schema';
import { NOTIFICATION_TYPE_TO_CATEGORY } from '../constants/type-to-category.map';
import { NotificationPreferencesService } from './notification-preferences.service';
import { NotificationTemplatesService } from './notification-templates.service';
import { NotificationDeliveryService } from './notification-delivery.service';
import { DispatchNotificationDto } from '../dto/dispatch-notification.dto';
import { NotificationsGateway } from '../gateways/notifications.gateway';
import { normalizeLocale } from '../../../common/utils/locale.util';

const EXTERNAL_CHANNELS = [NotificationChannel.EMAIL, NotificationChannel.TELEGRAM];

/**
 * Єдина точка для всіх сповіщень. Налаштування людини вирішують, чи слати і куди:
 * у додаток одразу, на пошту й у Telegram — через фонову доставку.
 */
@Injectable()
export class NotificationDispatcher {
  constructor(
    @InjectModel(Profile.name) private profileModel: Model<ProfileDocument>,
    @InjectModel(Account.name) private accountModel: Model<AccountDocument>,
    @InjectModel(Notification.name) private notificationModel: Model<NotificationDocument>,
    private readonly preferencesService: NotificationPreferencesService,
    private readonly templatesService: NotificationTemplatesService,
    private readonly delivery: NotificationDeliveryService,
    @Optional() private readonly gateway?: NotificationsGateway,
  ) {}

  async dispatch(dto: DispatchNotificationDto): Promise<NotificationDocument | null> {
    const category = NOTIFICATION_TYPE_TO_CATEGORY[dto.type];
    const preference = await this.resolvePreference(dto, category);
    if (!preference.enabled) {
      return null;
    }

    const account = await this.accountModel
      .findById(dto.accountId)
      .select('email locale telegram')
      .lean()
      .exec();
    if (!account) {
      return null;
    }

    // Пишемо мовою одержувача, а не того, хто зробив дію
    const lang = normalizeLocale(account.locale ?? dto.lang);
    const { title, message, link } = this.templatesService.build(
      dto.type,
      dto.metadata,
      dto.link,
      lang,
    );

    // Підписка продавця має власні канали, загальне налаштування лише вмикає чи вимикає тему
    const channels = dto.channels ?? preference.channels ?? [NotificationChannel.IN_APP];
    let notification: NotificationDocument | null = null;

    if (channels.includes(NotificationChannel.IN_APP) && !dto.skipInApp) {
      notification = await this.createInAppNotification({
        accountId: dto.accountId,
        profileId: dto.profileId,
        type: dto.type,
        category,
        title,
        message,
        link,
        metadata: dto.metadata,
      });
      await this.pushToOpenTabs(dto.accountId, notification);
    }

    const external = channels.filter(
      (channel) =>
        EXTERNAL_CHANNELS.includes(channel) &&
        (channel !== NotificationChannel.TELEGRAM || Boolean(account.telegram?.chatId)),
    );
    if (external.length > 0) {
      this.delivery.enqueue({
        accountId: dto.accountId,
        channels: external,
        email: account.email,
        telegramChatId: account.telegram?.chatId,
        title,
        message,
        link,
        lang,
        telegram: external.includes(NotificationChannel.TELEGRAM)
          ? this.templatesService.buildTelegram(dto.type, dto.metadata, dto.details, lang)
          : undefined,
      });
    }

    return notification;
  }

  isAccountOnline(accountId: string): boolean {
    return this.gateway?.isAccountOnline(accountId) ?? false;
  }

  /**
   * Налаштування теми. Без профілю (повідомлення в чаті стосуються акаунта) тема ввімкнена,
   * якщо її ввімкнено хоч в одному профілі, а канали — усі вибрані в таких профілях.
   */
  private async resolvePreference(
    dto: DispatchNotificationDto,
    category: NotificationCategory,
  ): Promise<CategoryPreference> {
    if (dto.profileId) {
      const profile = await this.profileModel.findById(dto.profileId).exec();
      return this.preferencesService.getCategoryPreference(
        profile?.notificationPreferences,
        category,
      );
    }

    const profiles = await this.profileModel
      .find({ accountId: new Types.ObjectId(dto.accountId) })
      .select('notificationPreferences')
      .exec();
    if (profiles.length === 0) {
      return this.preferencesService.getCategoryPreference(undefined, category);
    }

    const enabled = profiles
      .map((profile) =>
        this.preferencesService.getCategoryPreference(profile.notificationPreferences, category),
      )
      .filter((preference) => preference.enabled);
    return {
      enabled: enabled.length > 0,
      channels: [...new Set(enabled.flatMap((preference) => preference.channels ?? []))],
    };
  }

  private async pushToOpenTabs(accountId: string, notification: NotificationDocument) {
    if (!this.gateway) return;
    const unreadCount = await this.notificationModel
      .countDocuments({ accountId: new Types.ObjectId(accountId), read: false })
      .exec();
    this.gateway.emitToAccount(accountId, 'notification:new', notification);
    this.gateway.emitToAccount(accountId, 'notification:unread_count', { unreadCount });
  }

  private async createInAppNotification(data: {
    accountId: string;
    profileId?: string;
    type: NotificationType;
    category: NotificationCategory;
    title: string;
    message: string;
    link: string;
    metadata?: DispatchNotificationDto['metadata'];
  }): Promise<NotificationDocument> {
    const toId = (id?: string) => (id ? new Types.ObjectId(id) : undefined);
    const metadata: NotificationMetadata | undefined = data.metadata
      ? {
          requestId: toId(data.metadata.requestId),
          proposalId: toId(data.metadata.proposalId),
          senderAccountId: toId(data.metadata.senderAccountId),
          achievementId: data.metadata.achievementId,
        }
      : undefined;

    const notification = new this.notificationModel({
      accountId: new Types.ObjectId(data.accountId),
      profileId: data.profileId ? new Types.ObjectId(data.profileId) : null,
      type: data.type,
      category: data.category,
      title: data.title,
      message: data.message,
      link: data.link,
      metadata,
    });

    await notification.save();
    return notification;
  }
}
