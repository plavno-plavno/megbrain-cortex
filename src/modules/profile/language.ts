/** Языки системы (9, в т. ч. RTL арабский и урду). Пока язык не выбран — русский. */
export const LANGUAGES = [
  'ru',
  'en',
  'de',
  'es',
  'sv',
  'fi',
  'pl',
  'ar',
  'ur',
] as const;
export type Language = (typeof LANGUAGES)[number];
export const DEFAULT_LANGUAGE: Language = 'ru';
export const RTL_LANGUAGES: readonly Language[] = ['ar', 'ur'];
export const isLanguage = (v: unknown): v is Language =>
  typeof v === 'string' && (LANGUAGES as readonly string[]).includes(v);
