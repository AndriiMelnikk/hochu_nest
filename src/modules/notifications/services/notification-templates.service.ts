import { Injectable } from '@nestjs/common';
import { I18nContext, I18nService } from 'nestjs-i18n';
import { NotificationType } from '../../../database/schemas/notification.schema';
import { NotificationDetails, NotificationMetadataPayload } from '../dto/dispatch-notification.dto';
import {
  proposalFacts,
  ratingStars,
  renderTelegramCard,
  requestFacts,
  type TelegramCard,
  type Translate,
} from '../../telegram/telegram-format';

export interface NotificationTemplateResult {
  title: string;
  message: string;
  link: string;
}

@Injectable()
export class NotificationTemplatesService {
  constructor(private readonly i18n: I18nService) {}

  build(
    type: NotificationType,
    metadata?: NotificationMetadataPayload,
    linkOverride?: string,
    lang?: string,
  ): NotificationTemplateResult {
    const resolvedLang = lang ?? I18nContext.current()?.lang ?? 'uk';
    const args = {
      requestTitle: metadata?.requestTitle ?? '',
      reason: metadata?.reason ?? '',
      rating: metadata?.rating ?? 0,
    };

    const title = this.i18n.t(`common.notifications.templates.${type}.title`, {
      lang: resolvedLang,
      args,
    });
    const message = this.i18n.t(`common.notifications.templates.${type}.message`, {
      lang: resolvedLang,
      args,
    });

    const link = linkOverride ?? this.buildDefaultLink(type, metadata);

    return { title, message, link };
  }

  /** Готовий HTML повідомлення в Telegram і підпис кнопки мовою одержувача. */
  buildTelegram(
    type: NotificationType,
    metadata: NotificationMetadataPayload | undefined,
    details: NotificationDetails | undefined,
    lang: string,
  ): { html: string; button: string } {
    const text = (key: string) => this.i18n.t(`common.telegram.cards.${type}.${key}`, { lang });
    const t: Translate = (key, args) => this.i18n.t(`common.telegram.facts.${key}`, { lang, args });

    const card: TelegramCard = {
      heading: text('heading'),
      // У повідомлення з чату немає назви, про яку говорить вступ
      intro: type === NotificationType.NEW_MESSAGE ? undefined : text('intro'),
      subject: metadata?.requestTitle ? `«${metadata.requestTitle}»` : undefined,
      ...this.telegramDetails(type, metadata, details, lang, t),
    };
    return { html: renderTelegramCard(card), button: text('button') };
  }

  private telegramDetails(
    type: NotificationType,
    metadata: NotificationMetadataPayload | undefined,
    details: NotificationDetails | undefined,
    lang: string,
    t: Translate,
  ): Partial<TelegramCard> {
    const { request, proposal, review, messageText, achievement } = details ?? {};
    switch (type) {
      case NotificationType.NEW_PROPOSAL:
      case NotificationType.PROPOSAL_ACCEPTED:
      case NotificationType.PROPOSAL_REJECTED:
      case NotificationType.PROPOSAL_CANCELLED:
        return proposal
          ? {
              facts: proposalFacts(proposal, t),
              quoteTitle: proposal.title,
              quote: proposal.description,
            }
          : {};
      case NotificationType.NEW_REQUEST_IN_CATEGORY:
        return request ? { facts: requestFacts(request, lang, t), quote: request.description } : {};
      case NotificationType.REQUEST_REJECTED:
        return metadata?.reason ? { quoteTitle: t('reason'), quote: metadata.reason } : {};
      case NotificationType.REVIEW_RECEIVED:
        return {
          facts: [
            { icon: '🌟', label: t('rating'), value: ratingStars(metadata?.rating ?? 0) },
            ...(review ? [{ icon: '👤', label: t('author'), value: review.authorName }] : []),
          ],
          quote: review?.comment,
        };
      case NotificationType.NEW_MESSAGE:
        return { quote: messageText };
      case NotificationType.ACHIEVEMENT_UNLOCKED:
        return achievement
          ? { subject: `${achievement.icon} ${achievement.name}`, quote: achievement.description }
          : {};
      default:
        return {};
    }
  }

  private buildDefaultLink(type: NotificationType, metadata?: NotificationMetadataPayload): string {
    if (metadata?.proposalId) {
      return `/proposal/${metadata.proposalId}`;
    }
    if (metadata?.requestId) {
      return `/request/${metadata.requestId}`;
    }
    if (type === NotificationType.NEW_MESSAGE) {
      return '/messages';
    }
    if (type === NotificationType.ACHIEVEMENT_UNLOCKED) {
      return '/achievements';
    }
    return '/notifications';
  }
}
