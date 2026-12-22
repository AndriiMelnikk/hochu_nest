import { NotificationType } from '../../../database/schemas/notification.schema';
import type { ProposalSummary, RequestSummary } from '../../telegram/telegram-format';
import { NotificationChannel } from '../../../database/enums/notification-category.enum';

export interface NotificationMetadataPayload {
  requestId?: string;
  proposalId?: string;
  senderAccountId?: string;
  achievementId?: string;
  requestTitle?: string;
  rating?: number;
  /** Причина відхилення запиту модератором. */
  reason?: string;
}

export interface NotificationDetails {
  request?: RequestSummary;
  proposal?: ProposalSummary;
  review?: { authorName: string; comment?: string | null };
  /** Текст повідомлення з чату. */
  messageText?: string;
  achievement?: { icon: string; name: string; description: string };
}

export interface DispatchNotificationDto {
  type: NotificationType;
  accountId: string;
  profileId?: string;
  metadata?: NotificationMetadataPayload;
  link?: string;
  lang?: string;
  skipInApp?: boolean;
  /** Канали замість загальних налаштувань теми (наприклад, вибрані в підписці продавця). */
  channels?: NotificationChannel[];
  /** Подробиці, які бачить лише Telegram: на сайті вони є за посиланням. */
  details?: NotificationDetails;
}
