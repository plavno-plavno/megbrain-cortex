import { SECTIONS, sectionOf, type SectionKey } from "./diff";

export type SectionState = "ok" | "warn" | "error" | "none";
export interface Issue {
  path: string;
  message: string;
}

/** react-hook-form error paths: nested error object → list of `path: message`. */
export function flattenErrors(errors: unknown, prefix = ""): Issue[] {
  if (!errors || typeof errors !== "object") return [];
  const e = errors as Record<string, unknown>;
  if (typeof e.message === "string" && typeof e.type === "string") return [{ path: prefix, message: e.message }];
  return Object.entries(e).flatMap(([k, v]) => (k === "ref" || k === "root" ? [] : flattenErrors(v, prefix ? `${prefix}.${k}` : k)));
}

/**
 * Status of the left-hand sections: error if the section has a validation error; warning if it has a warning;
 * otherwise ready. Sections without content in the current spec (Run, Log) have no status unless given their own.
 */
export function sectionStates(errors: Issue[], warnings: Issue[], extra: Partial<Record<SectionKey, SectionState>> = {}): Record<SectionKey, SectionState> {
  const out = Object.fromEntries(SECTIONS.map((s) => [s.key, s.key === "launch" || s.key === "journal" ? "none" : "ok"])) as Record<SectionKey, SectionState>;
  Object.assign(out, extra);
  for (const w of warnings) {
    const s = sectionOf(w.path);
    if (out[s] !== "error") out[s] = "warn";
  }
  for (const e of errors) out[sectionOf(e.path)] = "error";
  return out;
}
