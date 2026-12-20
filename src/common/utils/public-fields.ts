import { RequestStatus } from '../../database/schemas/request.schema';

/**
 * Службові поля, які не віддаються в публічних відповідях (формат Mongoose `.select()`).
 * Модераторам ці поля доступні через адмін-API.
 */
export const HIDDEN_PROFILE_FIELDS = '-notificationPreferences -blockReason -blockedBy -blockedAt';
export const HIDDEN_REQUEST_FIELDS = '-moderationLog -moderatedBy';
export const HIDDEN_PROPOSAL_FIELDS =
  '-moderationLog -moderatedBy -moderatedAt -moderationReason -hiddenByModeration';

/** Статуси запиту, які бачить лише автор (і модератор): на модерації та відхилені. */
export const UNMODERATED_REQUEST_STATUSES: RequestStatus[] = [
  RequestStatus.PENDING,
  RequestStatus.REJECTED,
];

/** Фільтр статусу для чужих очей: запитаний статус або «все, крім немодерованих». */
export function publicRequestStatusFilter(status?: RequestStatus) {
  if (!status) return { $nin: UNMODERATED_REQUEST_STATUSES };
  return UNMODERATED_REQUEST_STATUSES.includes(status) ? { $in: [] } : status;
}
