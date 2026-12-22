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

/** Запасний вигляд для сповіщень без картки. */
export function formatNotification(title: string, message: string): string {
  return `<b>${escapeTelegramHtml(title)}</b>\n${escapeTelegramHtml(message)}`;
}

/** Рядок «💰 Ціна: 20 000 грн». */
export interface TelegramFact {
  icon: string;
  label: string;
  value: string;
}

/**
 * Єдиний вигляд усіх повідомлень бота: заголовок, про що мова, характеристики, цитата.
 * Усі поля — звичайний текст, екранує `renderTelegramCard`.
 */
export interface TelegramCard {
  heading: string;
  intro?: string;
  /** Назва запиту чи досягнення, виділяється жирним. */
  subject?: string;
  facts?: TelegramFact[];
  quoteTitle?: string;
  quote?: string | null;
}

const SUBJECT_LIMIT = 200;
/** Повідомлення Telegram — до 4096 символів; довгий опис людина прочитає на сайті. */
const QUOTE_LIMIT = 400;

function shorten(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit).trimEnd()}…` : text;
}

const bold = (text: string) => `<b>${escapeTelegramHtml(text)}</b>`;

export function renderTelegramCard(card: TelegramCard): string {
  const subject = card.subject?.replace(/\s+/g, ' ').trim();
  const about = [
    card.intro && escapeTelegramHtml(card.intro),
    subject && bold(shorten(subject, SUBJECT_LIMIT)),
  ];

  const facts = (card.facts ?? []).map(
    ({ icon, label, value }) => `${icon} ${escapeTelegramHtml(label)}: ${bold(value)}`,
  );

  // Абзаци опису лишаємо, зайві пробіли й порожні рядки прибираємо
  const quoteText = (card.quote ?? '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const quote = [
    card.quoteTitle && bold(shorten(card.quoteTitle, SUBJECT_LIMIT)),
    quoteText && escapeTelegramHtml(shorten(quoteText, QUOTE_LIMIT)),
  ]
    .filter(Boolean)
    .join('\n');

  return [
    bold(card.heading),
    about.filter(Boolean).join('\n'),
    facts.join('\n'),
    quote && `<blockquote>${quote}</blockquote>`,
  ]
    .filter(Boolean)
    .join('\n\n');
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

/** Що саме запропонував продавець. */
export interface ProposalSummary {
  title: string;
  description?: string | null;
  price: number;
  /** Номер варіанта з форми пропозиції (1–4), а не кількість днів. */
  estimatedTime?: number | null;
  /** Номер варіанта з форми пропозиції (1–5), а не кількість місяців. */
  warranty?: number | null;
  itemCondition?: string | null;
  seller?: { name: string; rating?: number | null; completedDeals?: number | null } | null;
}

/** Перекладає ключі з `common.telegram.facts.*` мовою одержувача. */
export type Translate = (key: string, args?: Record<string, string | number>) => string;

function money(value: number): string {
  return Math.round(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

const isLevel = (value: number | null | undefined, max: number): value is number =>
  value != null && Number.isInteger(value) && value >= 1 && value <= max;

function conditionFact(condition: string | null | undefined, t: Translate): TelegramFact[] {
  return condition === 'new' || condition === 'used'
    ? [{ icon: '📦', label: t('condition'), value: t(`condition_${condition}`) }]
    : [];
}

export function requestFacts(summary: RequestSummary, lang: string, t: Translate): TelegramFact[] {
  const facts: TelegramFact[] = [];
  const category = summary.category?.[lang as 'uk' | 'en'] ?? summary.category?.uk;
  if (category) facts.push({ icon: '📂', label: t('category'), value: category });

  if (summary.budgetMax != null) {
    const max = money(summary.budgetMax);
    const hasRange =
      summary.budgetMin != null && summary.budgetMin > 0 && summary.budgetMin < summary.budgetMax;
    facts.push({
      icon: '💰',
      label: t('budget'),
      value: hasRange
        ? t('budget_range', { min: money(summary.budgetMin!), max })
        : t('budget_up_to', { max }),
    });
  }
  if (summary.location) facts.push({ icon: '📍', label: t('location'), value: summary.location });
  facts.push(...conditionFact(summary.itemCondition, t));
  if (isLevel(summary.urgency, 4)) {
    facts.push({ icon: '⏰', label: t('urgency'), value: t(`urgency_${summary.urgency}`) });
  }
  return facts;
}

export function proposalFacts(proposal: ProposalSummary, t: Translate): TelegramFact[] {
  const facts: TelegramFact[] = [
    { icon: '💰', label: t('price'), value: t('price_value', { price: money(proposal.price) }) },
  ];
  if (isLevel(proposal.estimatedTime, 4)) {
    facts.push({ icon: '🚚', label: t('time'), value: t(`time_${proposal.estimatedTime}`) });
  }
  if (isLevel(proposal.warranty, 5)) {
    facts.push({ icon: '🛡', label: t('warranty'), value: t(`warranty_${proposal.warranty}`) });
  }
  facts.push(...conditionFact(proposal.itemCondition, t));

  const { seller } = proposal;
  if (seller?.name) {
    const parts = [seller.name];
    if (seller.rating) parts.push(`⭐ ${seller.rating.toFixed(1)}`);
    if (seller.completedDeals) parts.push(t('deals', { count: seller.completedDeals }));
    facts.push({ icon: '👤', label: t('seller'), value: parts.join(' · ') });
  }
  return facts;
}

/** «★★★★☆ 4/5» */
export function ratingStars(rating: number): string {
  const full = Math.max(0, Math.min(5, Math.round(rating)));
  return `${'★'.repeat(full)}${'☆'.repeat(5 - full)} ${rating}/5`;
}
