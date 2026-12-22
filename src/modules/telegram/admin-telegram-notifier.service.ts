import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { I18nService } from 'nestjs-i18n';
import { AdminRoleEntity, AdminRoleDocument } from '../../database/schemas/admin-role.schema';
import { AdminUser, AdminUserDocument } from '../../database/schemas/admin-user.schema';
import { SYSTEM_ADMIN_ROLE, type AdminPermission } from '../admin/admin-permissions';
import { TelegramApiError, TelegramBotClient } from './telegram-bot.client';
import {
  escapeTelegramHtml,
  isPublicUrl,
  requestDetails,
  type RequestSummary,
} from './telegram-format';
import { TelegramLinkService } from './telegram-link.service';

/** Мова службових повідомлень для персоналу. */
const STAFF_LANG = 'uk';

/**
 * Службові сповіщення персоналу в того самого бота: запит чекає на модерацію.
 * Одержувачі — активні співробітники, які підключили бота в адмінці й мають потрібне право.
 */
@Injectable()
export class AdminTelegramNotifier {
  private readonly logger = new Logger(AdminTelegramNotifier.name);

  constructor(
    @InjectModel(AdminUser.name) private readonly adminModel: Model<AdminUserDocument>,
    @InjectModel(AdminRoleEntity.name) private readonly roleModel: Model<AdminRoleDocument>,
    private readonly bot: TelegramBotClient,
    private readonly links: TelegramLinkService,
    private readonly config: ConfigService,
    private readonly i18n: I18nService,
  ) {}

  /** Ніколи не кидає помилку: збій Telegram не повинен заважати створенню запиту. */
  async notifyRequestPending(
    requestId: string,
    summary: RequestSummary,
    resubmitted = false,
  ): Promise<number> {
    try {
      if (!this.bot.configured) return 0;
      const chatIds = await this.recipients('moderation.requests');
      if (chatIds.length === 0) return 0;

      const t = (key: string, args?: Record<string, string | number>) =>
        this.i18n.t(`common.telegram.${key}`, { lang: STAFF_LANG, args });
      const heading = t(resubmitted ? 'admin.edited_request' : 'admin.new_request');
      const details = requestDetails(summary, STAFF_LANG, (key, args) => t(`request.${key}`, args));

      const frontendUrl = this.config.get<string>('app.frontendUrl') ?? '';
      const url = `${frontendUrl}/admin/moderation/requests?request=${requestId}`;
      let text = `<b>${escapeTelegramHtml(heading)}</b>\n${escapeTelegramHtml(summary.title)}`;
      if (details) text += `\n\n${escapeTelegramHtml(details)}`;
      const button = isPublicUrl(url) ? { text: t('admin.review_button'), url } : undefined;
      if (!button) text += `\n${url}`;

      let sent = 0;
      for (const chatId of chatIds) {
        try {
          await this.bot.sendMessage(chatId, text, { button });
          sent++;
        } catch (error) {
          if (error instanceof TelegramApiError && error.chatUnavailable) {
            await this.links.unlinkChat(chatId);
          } else {
            this.logger.warn(`Staff notification failed: ${(error as Error).message}`);
          }
        }
      }
      return sent;
    } catch (error) {
      this.logger.error(`Staff notification failed: ${(error as Error).message}`);
      return 0;
    }
  }

  private async recipients(permission: AdminPermission): Promise<string[]> {
    const staff = await this.adminModel
      .find({ isActive: true, 'telegram.chatId': { $exists: true } })
      .select('role telegram')
      .lean()
      .exec();
    if (staff.length === 0) return [];

    const roles = await this.roleModel
      .find({ key: { $in: staff.map((member) => member.role) } })
      .select('key permissions')
      .lean()
      .exec();
    const allowed = new Set(
      roles.filter((role) => role.permissions.includes(permission)).map((role) => role.key),
    );
    allowed.add(SYSTEM_ADMIN_ROLE);

    return [
      ...new Set(
        staff
          .filter((member) => allowed.has(member.role) && member.telegram?.chatId)
          .map((member) => member.telegram!.chatId),
      ),
    ];
  }
}
