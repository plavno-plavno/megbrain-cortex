"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type Page } from "./api";
import { useT } from "./i18n";

/** Admin API list query with parameters (search, filters, page). */
export function useList<T>(path: string, params: Record<string, string | number | undefined>) {
  const t = useT();
  const [page, setPage] = useState<Page<T> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const q = new URLSearchParams(
    Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== "")
      .map(([k, v]) => [k, String(v)]),
  ).toString();
  const reload = useCallback(async () => {
    try {
      setPage(await api<Page<T>>(`${path}?${q}`));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("Не удалось загрузить список"));
    }
  }, [path, q, t]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { page, error, reload };
}

/** Single admin API record (card). */
export function useOne<T>(path: string | null) {
  const t = useT();
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      setData(await api<T>(path));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : t("Не удалось загрузить"));
    }
  }, [path, t]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, reload, setData };
}
