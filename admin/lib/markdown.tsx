/**
 * Safe rendering of model responses (as in the megabrain client, renderer/lib/markdown.tsx): a subset of Markdown
 * is parsed into React elements, and raw HTML is not interpreted. Links are http(s)-only and open in a new tab.
 * Beyond the client: tables, blockquotes, and horizontal rules — assistant models frequently use them in replies.
 */
import { Fragment, type ReactNode } from "react";

const SAFE_URL = /^https?:\/\/[^\s]+$/i;

export function isSafeUrl(url: string): boolean {
  if (!SAFE_URL.test(url)) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

type OpenLink = (url: string) => void;

/** Inline formatting: `code`, **bold**, *italic*, [text](url). */
export function renderInline(text: string, openLink: OpenLink, key = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[[^\]\n]+\]\([^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const k = `${key}-${n++}`;
    if (m[1])
      out.push(
        <code key={k} className="rounded bg-black/30 px-1 font-mono text-[0.9em]">
          {tok.slice(1, -1)}
        </code>,
      );
    else if (m[2]) out.push(<strong key={k}>{renderInline(tok.slice(2, -2), openLink, k)}</strong>);
    else if (m[3]) out.push(<em key={k}>{renderInline(tok.slice(1, -1), openLink, k)}</em>);
    else {
      const [, label = "", url = ""] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok) ?? [];
      if (isSafeUrl(url))
        out.push(
          <a
            key={k}
            href={url}
            className="text-primary underline underline-offset-2"
            onClick={(e) => {
              e.preventDefault();
              openLink(url);
            }}
          >
            {label}
          </a>,
        );
      else out.push(tok);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Blocks: fenced code in ```, headings, lists, paragraphs. */
export function Markdown({ text, openLink }: { text: string; openLink: OpenLink }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let b = 0;
  while (i < lines.length) {
    const line = lines[i] as string;
    if (line.startsWith("```")) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] as string).startsWith("```")) body.push(lines[i++] as string);
      i += 1;
      blocks.push(
        <pre key={b++} className="my-2 overflow-x-auto rounded bg-black/30 p-3 font-mono text-sm">
          {body.join("\n")}
        </pre>,
      );
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      blocks.push(
        <p key={b} className={h[1] === "#" ? "mt-3 mb-1 text-base font-semibold" : "mt-3 mb-1 font-semibold"}>
          {renderInline(h[2] as string, openLink, `h${b}`)}
        </p>,
      );
      b += 1;
      i += 1;
      continue;
    }
    if (/^\s*(---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push(<hr key={b++} className="my-3 border-border" />);
      i += 1;
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] as string)) {
      const cells = (l: string) =>
        l
          .trim()
          .replace(/^\||\|$/g, "")
          .split("|")
          .map((c) => c.trim());
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i] as string)) rows.push(cells(lines[i++] as string));
      blocks.push(
        <div key={b} className="my-2 overflow-x-auto">
          <table className="w-full border-collapse text-start text-[0.92em]">
            <thead>
              <tr>
                {head.map((c, j) => (
                  <th key={j} className="border-b border-border px-2 py-1 text-start font-semibold">
                    {renderInline(c, openLink, `th${b}-${j}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((c, j) => (
                    <td key={j} className="border-b border-border/50 px-2 py-1 align-top">
                      {renderInline(c, openLink, `td${b}-${ri}-${j}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      b += 1;
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i] as string)) quote.push((lines[i++] as string).replace(/^\s*>\s?/, ""));
      blocks.push(
        <blockquote key={b} className="my-2 border-s-2 border-border ps-3 text-foreground/80">
          {quote.map((q, j) => (
            <p key={j}>{renderInline(q, openLink, `q${b}-${j}`)}</p>
          ))}
        </blockquote>,
      );
      b += 1;
      continue;
    }
    if (/^\s*([-*]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[i] as string)) items.push((lines[i++] as string).replace(/^\s*([-*]|\d+[.)])\s+/, ""));
      const Tag = ordered ? "ol" : "ul";
      blocks.push(
        <Tag key={b} className={`my-1 ps-6 ${ordered ? "list-decimal" : "list-disc"}`}>
          {items.map((it, j) => (
            <li key={j}>{renderInline(it, openLink, `l${b}-${j}`)}</li>
          ))}
        </Tag>,
      );
      b += 1;
      continue;
    }
    if (line.trim() === "") {
      i += 1;
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      (lines[i] as string).trim() !== "" &&
      !(lines[i] as string).startsWith("```") &&
      !/^(#{1,4})\s/.test(lines[i] as string) &&
      !/^\s*([-*]|\d+[.)])\s+/.test(lines[i] as string) &&
      !/^\s*(\||>)/.test(lines[i] as string)
    )
      para.push(lines[i++] as string);
    blocks.push(
      <p key={b} className="my-1 whitespace-pre-wrap">
        {para.map((p, j) => (
          <Fragment key={j}>
            {j > 0 ? "\n" : null}
            {renderInline(p, openLink, `p${b}-${j}`)}
          </Fragment>
        ))}
      </p>,
    );
    b += 1;
  }
  return <div className="break-words">{blocks}</div>;
}
