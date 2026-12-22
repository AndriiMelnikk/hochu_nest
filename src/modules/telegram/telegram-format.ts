/** Екранування для parse_mode=HTML: Telegram розбирає лише ці три символи. */
export function escapeTelegramHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Telegram відхиляє кнопки з localhost та IP-адресами, тож такі посилання йдуть текстом. */
export function isPublicUrl(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol !== 'https:' && protocol !== 'http:') return false;
    if (hostname === 'localhost' || /^[\d.]+$/.test(hostname) || hostname.includes(':')) {
      return false;
    }
    return hostname.includes('.');
  } catch {
    return false;
  }
}

export function formatNotification(title: string, message: string, details?: string): string {
  const head = `<b>${escapeTelegramHtml(title)}</b>\n${escapeTelegramHtml(message)}`;
  return details ? `${head}\n\n${escapeTelegramHtml(details)}` : head;
}

/** Те, що варто показати про запит прямо в повідомленні, щоб не відкривати сайт. */
export interface RequestSummary {
  title: string;
  description?: string | null;
  category?: { uk?: string; en?: string } | null;
  budgetMin?: number | null;
  budgetMax?: number | null;
  location?: string | null;
  itemCondition?: string | null;
  urgency?: number | null;
}

export type Translate = (key: string, args?: Record<string, string | number>) => string;

const DESCRIPTION_LIMIT = 400;

function money(value: number): string {
  return Math.round(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/**
 * Характеристики й опис запиту звичайним текстом (екранує той, хто надсилає).
 * `t` перекладає ключі з `common.telegram.request.*` мовою одержувача.
 */
export function requestDetails(summary: RequestSummary, lang: string, t: Translate): string {
  const facts: string[] = [];
  const category = summary.category?.[lang as 'uk' | 'en'] ?? summary.category?.uk;
  if (category) facts.push(`${t('category')}: ${category}`);

  if (summary.budgetMax != null) {
    const budget =
      summary.budgetMin != null && summary.budgetMin > 0 && summary.budgetMin < summary.budgetMax
        ? t('budget_range', { min: money(summary.budgetMin), max: money(summary.budgetMax) })
        : t('budget_up_to', { max: money(summary.budgetMax) });
    facts.push(`${t('budget')}: ${budget}`);
  }
  if (summary.location) facts.push(`${t('location')}: ${summary.location}`);
  if (summary.itemCondition === 'new' || summary.itemCondition === 'used') {
    facts.push(`${t('condition')}: ${t(`condition_${summary.itemCondition}`)}`);
  }
  if (summary.urgency != null && summary.urgency >= 1 && summary.urgency <= 4) {
    facts.push(`${t('urgency')}: ${t(`urgency_${summary.urgency}`)}`);
  }

  const description = (summary.description ?? '').replace(/\s+/g, ' ').trim();
  const short =
    description.length > DESCRIPTION_LIMIT
      ? `${description.slice(0, DESCRIPTION_LIMIT).trimEnd()}…`
      : description;

  return [facts.join('\n'), short].filter(Boolean).join('\n\n');
}
