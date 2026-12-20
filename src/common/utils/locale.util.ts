import { I18nContext } from 'nestjs-i18n';

export type AppLocale = 'uk' | 'en';

export function normalizeLocale(value?: string | null): AppLocale {
  return value?.toLowerCase().startsWith('en') ? 'en' : 'uk';
}

/** Мова поточного HTTP-запиту (параметр ?lang або Accept-Language), якщо вона є. */
export function requestLocale(): AppLocale | undefined {
  const lang = I18nContext.current()?.lang;
  return lang ? normalizeLocale(lang) : undefined;
}
