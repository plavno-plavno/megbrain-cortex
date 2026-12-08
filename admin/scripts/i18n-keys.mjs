/* global URL, console, process */
// Ключи переводов консоли: все строковые литералы с кириллицей в коде (комментарии не считаются).
// `node scripts/i18n-keys.mjs` — список ключей в lib/i18n/keys.json и отчёт, каких переводов не хватает;
// `--check` — ненулевой выход, если в каком-то словаре нет ключа (для CI и тестов).
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DIRS = ["app", "components", "lib"];
const SKIP = [/\.test\.tsx?$/];
const CYR = /[А-Яа-яЁё]/;
const LANGS = ["en", "de", "es", "sv", "fi", "pl", "ar", "ur"];

const files = [];
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|tsx)$/.test(e.name) && !SKIP.some((r) => r.test(p))) files.push(p);
  }
};
DIRS.forEach((d) => walk(path.join(root, d)));
// Подсказки, которые присылает сервер и консоль переводит при показе (подсказки моделей конструктора).
files.push(path.join(root, "../src/modules/agents/builder/builder.service.ts"));

const keys = new Map();
for (const f of files) {
  const src = ts.createSourceFile(f, fs.readFileSync(f, "utf8"), ts.ScriptTarget.Latest, true, f.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const visit = (n) => {
    let text = null;
    if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) text = n.text;
    else if (ts.isJsxText(n)) text = n.text.trim();
    if (text && CYR.test(text)) {
      const at = path.relative(root, f) + ":" + (src.getLineAndCharacterOfPosition(n.getStart()).line + 1);
      if (!keys.has(text)) keys.set(text, at);
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
}
const sorted = [...keys.keys()].sort();
fs.writeFileSync(path.join(root, "lib/i18n/keys.json"), JSON.stringify(Object.fromEntries(sorted.map((k) => [k, keys.get(k)])), null, 2) + "\n");
let missing = 0;
for (const l of LANGS) {
  const dict = JSON.parse(fs.readFileSync(path.join(root, `lib/i18n/${l}.json`), "utf8"));
  const miss = sorted.filter((k) => !dict[k]);
  // Подстановки {x} в переводе — те же, что в ключе.
  const vars = (s) =>
    [...s.matchAll(/\{(\w+)\}/g)]
      .map((m) => m[1])
      .sort()
      .join(",");
  const badVars = sorted.filter((k) => dict[k] && vars(dict[k]) !== vars(k));
  if (badVars.length) console.log(`${l}: подстановки не совпадают: ${badVars.slice(0, 5).join(" | ")}`);
  missing += badVars.length;
  const extra = Object.keys(dict).filter((k) => !keys.has(k));
  missing += miss.length;
  console.log(`${l}: ${sorted.length - miss.length}/${sorted.length}` + (extra.length ? `, лишних ${extra.length}` : ""));
}
console.log(`ключей: ${sorted.length}`);
if (process.argv.includes("--check") && missing) process.exit(1);
