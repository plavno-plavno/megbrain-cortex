export const DEFAULT_LANGUAGE = "en";

/** Right-to-left (RTL) languages. */
export const RTL = ["ar", "ur"];

/** Page language and text direction (Arabic and Urdu are right-to-left). */
export function applyLanguage(lang: string) {
  document.documentElement.lang = lang;
  document.documentElement.dir = RTL.includes(lang) ? "rtl" : "ltr";
}
