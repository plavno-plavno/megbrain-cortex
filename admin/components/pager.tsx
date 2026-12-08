"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Page } from "@/lib/api";
import { useT } from "@/lib/i18n";

export function Pager({ page, onPage }: { page: Page<unknown> | null; onPage: (p: number) => void }) {
  const t = useT();
  if (!page || page.total <= page.limit) return null;
  const pages = Math.ceil(page.total / page.limit);
  const btn = "grid h-8 w-8 place-items-center rounded-full border border-input transition-colors duration-500 hover:bg-white hover:text-black disabled:opacity-30";
  return (
    <div className="flex items-center justify-end gap-3 text-xs text-muted-foreground" data-testid="pager">
      <span>{t("{page} из {pages} · всего {total}", { page: page.page, pages, total: page.total })}</span>
      <button type="button" className={btn} aria-label={t("Назад")} disabled={page.page <= 1} onClick={() => onPage(page.page - 1)}>
        <ChevronLeft className="h-4 w-4" />
      </button>
      <button type="button" className={btn} aria-label={t("Вперёд")} disabled={page.page >= pages} onClick={() => onPage(page.page + 1)}>
        <ChevronRight className="h-4 w-4" />
      </button>
    </div>
  );
}
