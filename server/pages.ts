/**
 * The sign-in pages: plain HTML with one inline style sheet. No script and nothing from another
 * host, so there is nothing a third party could change or observe.
 */
import { createHash } from "node:crypto";
import { renderSVG } from "uqr";

const STYLE = `
:root{color-scheme:light dark;--page:#f4f1fd;--glow:#ddd3fb;--dot:#cfc4f2;--card:#fff;--text:#1d1930;--muted:#5f5a75;--line:#e4dff5;--accent:#6d28d9;--hover:#5b21b6}
@media (prefers-color-scheme:dark){:root{--page:#120e22;--glow:#2e2059;--dot:#372b63;--card:#1c1732;--text:#f4f2ff;--muted:#aea7c8;--line:#362d5a;--accent:#7c3aed;--hover:#8b5cf6}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px;background:radial-gradient(52rem 32rem at 88% 0,var(--glow),transparent 70%),radial-gradient(40rem 28rem at 0 100%,var(--glow),transparent 70%),var(--page);color:var(--text);font:16px/1.5 system-ui,sans-serif}
body::before{content:"";position:fixed;inset:0;opacity:.6;background-image:radial-gradient(var(--dot) 1px,transparent 1.5px);background-size:24px 24px}
main{position:relative;width:100%;max-width:28rem;background:var(--card);border:1px solid var(--line);border-radius:18px;padding:28px 24px;box-shadow:0 20px 50px rgba(20,10,60,.18)}
header{display:flex;align-items:center;gap:10px;margin:0 0 20px;color:var(--muted);font-size:.85rem;font-weight:500;overflow-wrap:anywhere}
header svg{flex:none;width:36px;height:36px}
h1{font-size:1.6rem;line-height:1.2;letter-spacing:-.015em;margin:0 0 12px}
p{margin:0 0 16px}
p:last-child{margin-bottom:0}
.muted{color:var(--muted);font-size:.9rem}
.strong{font-weight:600;overflow-wrap:anywhere}
.button{display:block;width:100%;border:0;border-radius:10px;padding:13px;background:var(--accent);color:#fff;font:600 1rem system-ui,sans-serif;text-align:center;text-decoration:none;cursor:pointer}
.button:hover{background:var(--hover)}
.button:focus-visible{outline:2px solid var(--text);outline-offset:2px}
.link{display:block;user-select:all;-webkit-user-select:all;overflow-wrap:anywhere;border:1px dashed var(--accent);border-radius:10px;padding:12px;margin:0 0 16px;font:.85rem ui-monospace,monospace}
.qr{display:block;width:100%;max-width:16rem;margin:0 auto 16px;background:#fff;border:1px solid var(--line);border-radius:12px;padding:8px}
.qr svg{display:block;width:100%;height:auto}
`;

/** The plugin's icon, drawn in the page itself: nothing is loaded from anywhere. */
const MARK = `<svg viewBox="0 0 256 256" aria-hidden="true"><rect x="8" y="8" width="240" height="240" rx="48" fill="#6d28d9"/><path fill="none" stroke="#fff" stroke-width="22" stroke-linecap="round" d="M98 60a38 38 0 1 0 0 76a38 38 0 0 0 0-76zM125 125l66 66M157 157l22-22M184 184l20-20"/></svg>`;

export const STYLE_HASH = `'sha256-${createHash("sha256").update(STYLE).digest("base64")}'`;

export const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );

export interface Page {
  language: "en" | "de";
  /** The host name people sign in to, so they can tell where they are. */
  host?: string;
  title: string;
  /** Already safe HTML; build it with the helpers below. */
  body: string[];
}

export const paragraph = (text: string, kind?: "muted" | "strong") =>
  `<p${kind ? ` class="${kind}"` : ""}>${escapeHtml(text)}</p>`;

export const buttonLink = (label: string, href: string) =>
  `<a class="button" href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;

export const buttonForm = (label: string, action: string, token: string) =>
  `<form method="post" action="${escapeHtml(action)}"><input type="hidden" name="token" value="${escapeHtml(token)}"><button class="button" type="submit">${escapeHtml(label)}</button></form>`;

export const linkBox = (link: string) =>
  `<code class="link" id="link">${escapeHtml(link)}</code>`;

export const qrCode = (value: string) => `<div class="qr" id="qr">${renderSVG(value)}</div>`;

export function render({ language, host, title, body }: Page): string {
  return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body><main>
<header>${MARK}${host ? `<span>${escapeHtml(host)}</span>` : ""}</header>
<h1>${escapeHtml(title)}</h1>
${body.join("\n")}
</main></body>
</html>
`;
}
