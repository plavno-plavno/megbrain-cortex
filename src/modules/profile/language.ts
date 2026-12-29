/** System languages (9, including RTL Arabic and Urdu). Defaults to English until selected. */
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
export const DEFAULT_LANGUAGE: Language = 'en';
export const RTL_LANGUAGES: readonly Language[] = ['ar', 'ur'];
export const isLanguage = (v: unknown): v is Language =>
  typeof v === 'string' && (LANGUAGES as readonly string[]).includes(v);
