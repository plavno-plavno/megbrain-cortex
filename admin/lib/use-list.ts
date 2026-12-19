"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, isAbortError, type Page } from "./api";
import { useT } from "./i18n";

type FetchErrorState =
  | { kind: "api"; message: string }
  | { kind: "fallback"; key: string }
  | null;

/** Admin API list query with parameters (search, filters, page). */
export function useList<T>(path: string, params: Record<string, string | number | undefined>) {
  const t = useT();
  const [page, setPage] = useState<Page<T> | null>(null);
  const [rawError, setRawError] = useState<FetchErrorState>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const q = new URLSearchParams(
    Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== "")
      .map(([k, v]) => [k, String(v)]),
  ).toString();

  const fetchList = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await api<Page<T>>(q ? `${path}?${q}` : path, { signal });
        if (signal?.aborted) return;
        setPage(res);
        setRawError(null);
      } catch (e) {
        if (signal?.aborted || isAbortError(e)) return;
        setRawError(
          e instanceof ApiError
            ? { kind: "api", message: e.message }
            : { kind: "fallback", key: "Не удалось загрузить список" },
        );
      }
    },
    [path, q],
  );

  const reload = useCallback(async () => {
    controllerRef.current?.abort();
    const ac = new AbortController();
    controllerRef.current = ac;
    await fetchList(ac.signal);
  }, [fetchList]);

  useEffect(() => {
    const ac = new AbortController();
    controllerRef.current?.abort();
    controllerRef.current = ac;
    void fetchList(ac.signal);
    return () => {
      ac.abort();
      if (controllerRef.current === ac) controllerRef.current = null;
    };
  }, [fetchList]);

  const error = rawError
    ? rawError.kind === "api"
      ? rawError.message
      : t(rawError.key)
    : null;
  return { page, error, reload };
}

/** Single admin API record (card). */
export function useOne<T>(path: string | null) {
  const t = useT();
  const [data, setData] = useState<T | null>(null);
  const [rawError, setRawError] = useState<FetchErrorState>(null);
  const controllerRef = useRef<AbortController | null>(null);

  const fetchOne = useCallback(
    async (signal?: AbortSignal) => {
      if (!path) return;
      try {
        const res = await api<T>(path, { signal });
        if (signal?.aborted) return;
        setData(res);
        setRawError(null);
      } catch (e) {
        if (signal?.aborted || isAbortError(e)) return;
        setRawError(
          e instanceof ApiError
            ? { kind: "api", message: e.message }
            : { kind: "fallback", key: "Не удалось загрузить" },
        );
      }
    },
    [path],
  );

  const reload = useCallback(async () => {
    controllerRef.current?.abort();
    const ac = new AbortController();
    controllerRef.current = ac;
    await fetchOne(ac.signal);
  }, [fetchOne]);

  useEffect(() => {
    const ac = new AbortController();
    controllerRef.current?.abort();
    controllerRef.current = ac;
    void fetchOne(ac.signal);
    return () => {
      ac.abort();
      if (controllerRef.current === ac) controllerRef.current = null;
    };
  }, [fetchOne]);

  const error = rawError
    ? rawError.kind === "api"
      ? rawError.message
      : t(rawError.key)
    : null;
  return { data, error, reload, setData };
}
