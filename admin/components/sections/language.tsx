"use client";

import { useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { useOne } from "@/lib/use-list";
import { cn } from "@/lib/utils";
import { Page } from "@/components/page";
import { List, Notice, Row } from "@/components/ui/fields";
import { useI18n } from "@/lib/i18n";

interface Settings {
  language: string;
  languages: string[];
  rtl: string[];
}

/** Language name in its own script and in Russian. */
export const LANGUAGE_NAMES: Record<string, { native: string; ru: string }> = {
  ru: { native: "Русский", ru: "русский" },
  en: { native: "English", ru: "английский" },
  de: { native: "Deutsch", ru: "немецкий" },
  es: { native: "Español", ru: "испанский" },
  sv: { native: "Svenska", ru: "шведский" },
  fi: { native: "Suomi", ru: "финский" },
  pl: { native: "Polski", ru: "польский" },
  ar: { native: "العربية", ru: "арабский" },
  ur: { native: "اردو", ru: "урду" },
};

/** System Settings → Language: personal setting for the current user, no permissions required. */
export function LanguageSection() {
  const { t, setLanguage } = useI18n();
  const s = useOne<Settings>("/me/settings");
  const [saving, setSaving] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const choose = async (lang: string) => {
    if (!s.data || lang === s.data.language || saving) return;
    setSaving(lang);
    setMsg(null);
    try {
      const r = await api<Settings>("/me/settings", { method: "PUT", body: { language: lang } });
      s.setData(r);
      setLanguage(r.language);
      setMsg({ tone: "ok", text: t("Язык системы: {name}.", { name: LANGUAGE_NAMES[lang]?.native ?? lang }) });
    } catch (e) {
      setMsg({ tone: "bad", text: e instanceof ApiError ? e.message : t("Не удалось сохранить язык") });
    } finally {
      setSaving(null);
    }
  };
  return (
    <Page testId="language" title={t("Язык")} lead={t("Язык системы для вашей учётной записи: интерфейс, ответы ассистента и уведомления. Настройка личная и не влияет на других пользователей.")}>
      {msg ? (
        <Notice tone={msg.tone} testId="language-msg">
          {msg.text}
        </Notice>
      ) : null}
      {s.error ? <Notice tone="bad">{s.error}</Notice> : null}
      {s.data ? (
        <List testId="language-list">
          {s.data.languages.map((l) => {
            const on = l === s.data!.language;
            const rtl = s.data!.rtl.includes(l);
            return (
              <Row key={l} testId={`language-${l}`} onClick={() => void choose(l)}>
                <span className={cn("grid h-5 w-5 shrink-0 place-items-center rounded-full border transition-colors duration-500", on ? "border-white bg-white text-black" : "border-input")}>
                  {saving === l ? <Loader2 className="h-3 w-3 animate-spin" /> : on ? <Check className="h-3 w-3" /> : null}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">
                    <bdi lang={l}>{LANGUAGE_NAMES[l]?.native ?? l}</bdi>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t(LANGUAGE_NAMES[l]?.ru ?? l)}
                    {rtl ? ` · ${t("письмо справа налево")}` : ""}
                  </p>
                </div>
                <span className="text-xs text-muted-foreground uppercase">{l}</span>
              </Row>
            );
          })}
        </List>
      ) : null}
    </Page>
  );
}
