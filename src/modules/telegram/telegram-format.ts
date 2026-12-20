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

export function formatNotification(title: string, message: string): string {
  return `<b>${escapeTelegramHtml(title)}</b>\n${escapeTelegramHtml(message)}`;
}
