/**
 * Styling for cortex login pages matching the megabrain client: wordmark with wave video inside letters,
 * letters fly in on load, dark and light themes. Script-free: page CSP forbids scripts,
 * theme toggle uses a checkbox and `:has()` selector; unchecked follows system theme.
 */

import { pageDir, pageT } from './page-i18n';

/** Wave video URL; served by `OAuthController.wave`. */
export const WAVE_PATH = '/oauth/assets/login-wave.mp4';

const LETTERS: ReadonlyArray<
  [string, string, string, string, string, number, number]
> = [
  // letter, offset x, offset y, rotation, easing curve, duration (s), delay (s)
  ['m', '-70vw', '0', '-25deg', 'cubic-bezier(.34,1.56,.64,1)', 1.05, 0],
  ['e', '-60vw', '0', '18deg', 'cubic-bezier(.16,1,.3,1)', 1.2, 0.12],
  ['g', '-55vw', '0', '-12deg', 'cubic-bezier(.68,-.55,.27,1.55)', 1.1, 0.06],
  ['a', '-50vw', '0', '30deg', 'cubic-bezier(.87,0,.13,1)', 0.95, 0.2],
  ['b', '0', '-60vh', '0deg', 'cubic-bezier(.22,1.6,.36,1)', 1, 0.3],
  ['r', '50vw', '0', '-30deg', 'cubic-bezier(.87,0,.13,1)', 0.95, 0.18],
  ['a', '55vw', '0', '12deg', 'cubic-bezier(.68,-.55,.27,1.55)', 1.1, 0.04],
  ['i', '60vw', '0', '-18deg', 'cubic-bezier(.16,1,.3,1)', 1.2, 0.14],
  ['n', '70vw', '0', '25deg', 'cubic-bezier(.34,1.56,.64,1)', 1.05, 0.02],
];

const flyCss = LETTERS.map(
  ([, x, y, r, e, d, dl], i) =>
    `@keyframes f${i}{from{transform:translate(${x},${y}) rotate(${r});opacity:0;filter:blur(6px)}35%{opacity:1}to{transform:none;opacity:1;filter:none}}` +
    `.w i:nth-child(${i + 1}){animation:f${i} ${d}s ${e} ${dl}s both}`,
).join('');

const CSS =
  // Dark theme is default; light theme follows system preference or checkbox.
  `:root{--bg:#000;--fg:#f5f5f5;--muted:#8a8a8a;--line:#343434;--card:#111;--ink:#fff;--knock:#000;--blend:multiply;` +
  `--base:linear-gradient(90deg,#1c1450,#24145a 50%,#171246);--accent:#4a2fb8;--err:#ff6b6b;--ease:cubic-bezier(.53,.21,0,1);color-scheme:dark}` +
  `@media (prefers-color-scheme:light){:root:not(:has(#t:checked)){--bg:#fff;--fg:#111;--muted:#6b6b6b;--line:#d6d6d6;--card:#f6f6f6;` +
  `--ink:#000;--knock:#fff;--blend:screen;--base:linear-gradient(90deg,#3b25a8,#5a2db8 50%,#33239a);--err:#c62828;color-scheme:light}}` +
  `@media (prefers-color-scheme:dark){:root:has(#t:checked){--bg:#fff;--fg:#111;--muted:#6b6b6b;--line:#d6d6d6;--card:#f6f6f6;` +
  `--ink:#000;--knock:#fff;--blend:screen;--base:linear-gradient(90deg,#3b25a8,#5a2db8 50%,#33239a);--err:#c62828;color-scheme:light}}` +
  `*{box-sizing:border-box}html,body{margin:0;min-height:100%}` +
  `body{background:var(--bg);color:var(--fg);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased;-moz-osx-font-smoothing:grayscale;display:grid;place-items:center;min-height:100vh;` +
  `transition:background-color .6s var(--ease),color .6s var(--ease)}` +
  `main{width:min(92vw,420px);display:flex;flex-direction:column;align-items:center;text-align:center}` +
  // Wordmark: video beneath the letter layer; layer uses theme background and contrast-colored letters in blend mode.
  `.w{position:relative;isolation:isolate;overflow:hidden;width:min(92vw,760px);margin:0 0 8px;user-select:none}` +
  `.w video,.w .b{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.w .b{background:var(--base)}` +
  `.w video{mix-blend-mode:screen;filter:brightness(1.2) contrast(1.1)}` +
  `.w span{position:relative;display:block;background:var(--knock);color:var(--ink);mix-blend-mode:var(--blend);` +
  `font-size:clamp(3.5rem,13vw,7.5rem);font-weight:900;letter-spacing:-.045em;line-height:1;padding:.04em 0 .2em;transition:background-color .6s var(--ease),color .6s var(--ease)}` +
  `.w i{display:inline-block;font-style:normal}` +
  flyCss +
  `@keyframes rise{from{opacity:0;transform:translateY(14px);filter:blur(4px)}to{opacity:1;transform:none;filter:none}}` +
  `.r{animation:rise .7s var(--ease) var(--d,0s) both}` +
  `p{margin:4px 0 28px;color:var(--muted);font-size:14px}` +
  `form{width:100%}` +
  // Fields match client underline-field: 14px label above 18px value; when empty, label sits in value position,
  // underline expands left to right. Label follows input (sibling selector); column-reverse places it on top.
  `.f{position:relative;display:flex;flex-direction:column-reverse;margin:0 0 20px;padding-top:8px;border-bottom:1px solid var(--line);text-align:left;font-size:14px}` +
  `.f::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:1px;background:var(--fg);transform:scaleX(0);transform-origin:left;transition:transform .6s var(--ease)}` +
  `.f:focus-within::after{transform:scaleX(1)}` +
  `.f input{display:block;width:100%;border:0;outline:0;background:transparent;color:var(--fg);font:inherit;font-size:18px;line-height:28px;letter-spacing:.025em;padding:8px 0}` +
  `.f label{display:block;color:var(--muted);font-size:14px;line-height:20px;pointer-events:none;transform:translateY(1.9rem);` +
  `transition:transform .3s var(--ease),font-size .3s var(--ease),color .4s var(--ease)}` +
  `.f input:focus+label,.f input:not(:placeholder-shown)+label,.f input:autofill+label{transform:none;font-size:12px;color:#8a8a8a}` +
  // Prevent browser autofill from painting its own background on the field.
  `.f input:-webkit-autofill{-webkit-text-fill-color:var(--fg);caret-color:var(--fg);box-shadow:0 0 0 1000px var(--bg) inset;transition:background-color 9999s}` +
  // Button: purple circle fill expanding from center.
  `button{position:relative;isolation:isolate;overflow:hidden;width:100%;height:48px;margin-top:14px;border-radius:999px;border:1px solid var(--fg);` +
  `background:var(--fg);color:var(--bg);font:inherit;font-size:15px;font-weight:500;cursor:pointer;transition:color .5s var(--ease),border-color .5s var(--ease)}` +
  `button::before{content:"";position:absolute;left:50%;top:50%;width:160%;aspect-ratio:1;border-radius:50%;background:var(--accent);transform:translate(-50%,-50%) scale(0);transition:transform .5s var(--ease);z-index:-1}` +
  `button:hover::before,button:focus-visible::before{transform:translate(-50%,-50%) scale(1)}button:hover,button:focus-visible{color:#fff;border-color:var(--accent)}` +
  // Secondary button (consent screen: "Deny").
  `button.s{background:transparent;color:var(--fg)}.c{color:var(--fg);font-weight:500}.u{word-break:break-all}` +
  `@keyframes shake{10%,90%{transform:translateX(-2px)}20%,80%{transform:translateX(4px)}30%,50%,70%{transform:translateX(-6px)}40%,60%{transform:translateX(6px)}}` +
  `.e{color:var(--err);animation:shake .5s cubic-bezier(.36,.07,.19,.97) both}` +
  // Theme toggle in the corner.
  `#t{position:absolute;opacity:0;pointer-events:none}` +
  `.tg{position:fixed;top:18px;right:18px;width:44px;height:24px;border-radius:999px;border:1px solid var(--line);cursor:pointer;transition:border-color .5s var(--ease)}` +
  `.tg::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:var(--fg);transition:transform .55s cubic-bezier(.625,.05,0,1),background-color .5s var(--ease)}` +
  `#t:checked+.tg::after{transform:translateX(20px)}#t:focus-visible+.tg{outline:2px solid var(--accent);outline-offset:2px}` +
  `@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-delay:0s!important;transition-duration:.01ms!important}}`;

const wordmark =
  `<h1 class="w" aria-label="megabrain"><span class="b" aria-hidden="true"></span>` +
  `<video src="${WAVE_PATH}" autoplay muted loop playsinline aria-hidden="true"></video>` +
  `<span aria-hidden="true">${LETTERS.map(([c]) => `<i>${c}</i>`).join('')}</span></h1>`;

/** Full login page: wordmark, subtitle, and body (form or error message). */
export function loginPageHtml(body: string, lang = 'ru'): string {
  const t = pageT(lang);
  return (
    `<!doctype html><html lang="${lang}" dir="${pageDir(lang)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<title>${t('megabrain — вход')}</title><style>${CSS}</style></head><body>` +
    `<input type="checkbox" id="t" aria-label="${t('Сменить тему')}"><label class="tg" for="t" title="${t('Сменить тему')}"></label>` +
    `<main>${wordmark}${body}</main></body></html>`
  );
}
