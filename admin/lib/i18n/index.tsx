"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { applyLanguage, DEFAULT_LANGUAGE } from "@/lib/language";
import { setApiLocale } from "@/lib/api";
import { loadMessages } from "./messages";

/**
 * Console translations. The key is the Russian string from code (console source language): code remains readable,
 * and an untranslated string falls back to Russian. Placeholders use `{name}`.
 */
export type Vars = Record<string, string | number>;
export type T = (text: string, vars?: Vars) => string;

const fill = (s: string, vars?: Vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s);

export function translate(dict: Record<string, string>, text: string, vars?: Vars): string {
  return fill(dict[text] || text, vars);
}

interface I18n {
  lang: string;
  t: T;
  setLanguage: (lang: string) => void;
  /** Date and number format for the locale. */
  locale: string;
}

const LOCALE: Record<string, string> = { ru: "ru-RU", en: "en-GB", de: "de-DE", es: "es-ES", sv: "sv-SE", fi: "fi-FI", pl: "pl-PL", ar: "ar", ur: "ur-PK" };

const Ctx = createContext<I18n>({ lang: DEFAULT_LANGUAGE, t: (s, v) => fill(s, v), setLanguage: () => {}, locale: "en-GB" });

export function I18nProvider({ lang, onChange, children }: { lang: string; onChange: (lang: string) => void; children: ReactNode }) {
  // Language dictionary is loaded as a separate file; the previous one is shown until it arrives.
  const [dict, setDict] = useState<{ lang: string; messages: Record<string, string> } | null>(null);
  useEffect(() => {
    let live = true;
    void loadMessages(lang).then((messages) => live && setDict({ lang, messages }));
    return () => {
      live = false;
    };
  }, [lang]);
  const setLanguage = useCallback(
    (l: string) => {
      applyLanguage(l);
      onChange(l);
    },
    [onChange],
  );
  const value = useMemo<I18n>(() => ({ lang: dict?.lang ?? DEFAULT_LANGUAGE, t: (s, v) => translate(dict?.messages ?? {}, s, v), setLanguage, locale: LOCALE[dict?.lang ?? DEFAULT_LANGUAGE] ?? "en-GB" }), [dict, setLanguage]);
  if (!dict) return null;
  setApiLocale(value.t, value.locale);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useI18n = () => useContext(Ctx);
export const useT = () => useContext(Ctx).t;
