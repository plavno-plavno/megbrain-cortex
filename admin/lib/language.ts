/** Языки с письмом справа налево. */
export const RTL = ["ar", "ur"];

/** Язык страницы и направление письма (арабский и урду — справа налево). */
export function applyLanguage(lang: string) {
  document.documentElement.lang = lang;
  document.documentElement.dir = RTL.includes(lang) ? "rtl" : "ltr";
}
