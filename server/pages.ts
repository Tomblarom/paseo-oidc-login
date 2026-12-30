/**
 * The sign-in pages: plain HTML with one inline style sheet and nothing from another host, so there
 * is nothing a third party could change or observe. Only the page with the one-time link has a script,
 * a small inline one for its copy buttons; the page works without it.
 */
import { createHash } from "node:crypto";
import { renderSVG } from "uqr";

const STYLE = `
:root{color-scheme:light dark;--page:#f4f1fd;--glow:#ddd3fb;--dot:#cfc4f2;--card:#fff;--text:#1d1930;--muted:#5f5a75;--line:#e4dff5;--accent:#6d28d9;--hover:#5b21b6}
@media (prefers-color-scheme:dark){:root{--page:#120e22;--glow:#2e2059;--dot:#372b63;--card:#1c1732;--text:#f4f2ff;--muted:#aea7c8;--line:#362d5a;--accent:#7c3aed;--hover:#8b5cf6}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100svh;display:flex;align-items:center;justify-content:center;padding:16px;background:radial-gradient(52rem 32rem at 88% 0,var(--glow),transparent 70%),radial-gradient(40rem 28rem at 0 100%,var(--glow),transparent 70%),var(--page);color:var(--text);font:16px/1.5 system-ui,sans-serif}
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
.steps{margin:0 0 12px;padding-left:1.4rem}
.steps li{margin:0 0 4px}
.actions{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 8px}
.actions .button{flex:1 1 14rem;width:auto}
.secondary{border:1px solid var(--line);border-radius:10px;padding:8px 14px;background:transparent;color:var(--text);font:500 .9rem system-ui,sans-serif;cursor:pointer}
.secondary:hover{border-color:var(--accent)}
.secondary:focus-visible{outline:2px solid var(--text);outline-offset:2px}
.status{min-height:1.5em;margin:0 0 8px;font-size:.9rem;font-weight:600}
[hidden]{display:none}
`;

/** The plugin's icon, drawn in the page itself: nothing is loaded from anywhere. */
const MARK = `<svg viewBox="0 0 256 256" aria-hidden="true"><rect x="8" y="8" width="240" height="240" rx="48" fill="#6d28d9"/><path fill="none" stroke="#fff" stroke-width="22" stroke-linecap="round" d="M98 60a38 38 0 1 0 0 76a38 38 0 0 0 0-76zM125 125l66 66M157 157l22-22M184 184l20-20"/></svg>`;

/**
 * Copies the one-time link. It reads the link from the page and keeps it nowhere else. Without it the
 * buttons it shows stay hidden and the link to the web app is an ordinary link.
 */
const COPY_SCRIPT = `
(() => {
  if (!navigator.clipboard?.writeText) return;
  const link = document.getElementById("link").textContent;
  const status = document.getElementById("status");
  const copy = () => {
    status.textContent = "";
    navigator.clipboard.writeText(link).then(
      () => { status.textContent = status.dataset.copied; },
      () => { status.textContent = status.dataset.failed; },
    );
  };
  const button = document.getElementById("copy");
  button.hidden = false;
  button.addEventListener("click", copy);
  const open = document.getElementById("open");
  if (open) {
    open.textContent = open.dataset.copy;
    open.addEventListener("click", copy);
  }
})();
`;

const hash = (content: string) => `'sha256-${createHash("sha256").update(content).digest("base64")}'`;

export const STYLE_HASH = hash(STYLE);
export const COPY_SCRIPT_HASH = hash(COPY_SCRIPT);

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
  /** Only the page with the one-time link. Its policy has to allow `COPY_SCRIPT_HASH`. */
  copyScript?: boolean;
}

export const paragraph = (text: string, kind?: "muted" | "strong") =>
  `<p${kind ? ` class="${kind}"` : ""}>${escapeHtml(text)}</p>`;

export const buttonLink = (label: string, href: string) =>
  `<a class="button" href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;

export const buttonForm = (label: string, action: string, token: string) =>
  `<form method="post" action="${escapeHtml(action)}"><input type="hidden" name="token" value="${escapeHtml(token)}"><button class="button" type="submit">${escapeHtml(label)}</button></form>`;

export const steps = (items: string[]) =>
  `<ol class="steps">${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ol>`;

/**
 * The buttons under the one-time link. As sent, this is at most a plain link to the web app;
 * `COPY_SCRIPT` adds the copying, so no button promises what the browser cannot do.
 */
export const linkActions = (
  text: { openPaseo: string; copyAndOpen: string; copyLink: string; copied: string; copyFailed: string },
  webApp: string | null,
) =>
  `<div class="actions">${
    webApp
      ? `<a class="button" id="open" href="${escapeHtml(webApp)}" target="_blank" rel="noopener" data-copy="${escapeHtml(text.copyAndOpen)}">${escapeHtml(text.openPaseo)}</a>`
      : ""
  }<button class="secondary" id="copy" type="button" hidden>${escapeHtml(text.copyLink)}</button></div>
<p class="status" id="status" aria-live="polite" data-copied="${escapeHtml(text.copied)}" data-failed="${escapeHtml(text.copyFailed)}"></p>`;

export const linkBox = (link: string) =>
  `<code class="link" id="link">${escapeHtml(link)}</code>`;

export const qrCode = (value: string) => `<div class="qr" id="qr">${renderSVG(value)}</div>`;

export function render({ language, host, title, body, copyScript }: Page): string {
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
</main>${copyScript ? `<script>${COPY_SCRIPT}</script>` : ""}</body>
</html>
`;
}
