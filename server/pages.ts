/**
 * The sign-in pages: plain HTML with one inline style sheet and nothing from another host, so there
 * is nothing a third party could change or observe. Only the page with the one-time link has a script,
 * a small inline one for its copy buttons; the page works without it.
 */
import { createHash } from "node:crypto";
import { renderSVG } from "uqr";

// Colors, type and spacing follow the light and system dark themes in Paseo 0.23's web app.
const STYLE = `
:root{
  color-scheme:light dark;
  --page:#fff;--card:#fafafa;--field:#f4f4f5;--text:#1a1a1e;--muted:#71717a;
  --line:#d4d4d8;--accent:#20744a;--on-accent:#fff;
  --ui:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
  --mono:SFMono-Regular,Menlo,Monaco,Consolas,"Liberation Mono","Courier New",monospace;
}
@media (prefers-color-scheme:dark){
  :root{--page:#000;--card:#181818;--field:#0a0a0a;--text:#fafafa;--muted:#a1a1aa;--line:#454545}
}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100svh;display:flex;padding:16px;background:var(--page);color:var(--text);font:14px/1.5 var(--ui)}
main{width:100%;max-width:420px;min-width:0;margin:auto;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:24px}
header{display:flex;align-items:center;gap:8px;margin:0 0 16px;color:var(--muted);font-size:12px;font-weight:500;overflow-wrap:anywhere}
header svg{flex:none;width:24px;height:24px;color:var(--text)}
h1{font-size:26px;line-height:1.3;font-weight:500;margin:0 0 12px}
p{margin:0 0 16px}
p:last-child{margin-bottom:0}
.muted{color:var(--muted)}
.strong{font-weight:600;overflow-wrap:anywhere}
.button,.secondary{display:flex;align-items:center;justify-content:center;min-height:44px;padding:8px 16px;font:600 14px/1.5 var(--ui);text-align:center;cursor:pointer}
.button{width:100%;border:1px solid transparent;border-radius:9999px;background:var(--accent);color:var(--on-accent);text-decoration:none}
.button:hover{background:color-mix(in srgb,var(--accent) 88%,#000)}
.button:focus-visible,.secondary:focus-visible{outline:2px solid var(--text);outline-offset:2px}
.link{display:block;user-select:all;-webkit-user-select:all;overflow-wrap:anywhere;background:var(--field);border:1px solid var(--line);border-radius:8px;padding:8px 12px;margin:0 0 16px;font:12px/1.5 var(--mono)}
.qr{display:block;width:100%;max-width:14rem;margin:0 auto 16px;background:#fff;border:1px solid var(--line);border-radius:8px;padding:8px}
.qr svg{display:block;width:100%;height:auto}
.steps{margin:0 0 8px;padding-left:1.4rem}
.steps li{margin:0 0 4px}
.actions{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 8px}
.actions .button{flex:1 1 12rem;width:auto;min-width:0}
.secondary{border:1px solid var(--muted);border-radius:9999px;background:transparent;color:var(--text)}
.secondary:hover{background:var(--field)}
.status{min-height:1.5em;margin:0 0 8px;font-size:12px;font-weight:600}
[hidden]{display:none}
`;

/** The key mark is drawn in the page itself. */
const MARK = `<svg viewBox="0 0 256 256" aria-hidden="true"><rect x="16" y="16" width="224" height="224" rx="48" fill="none" stroke="currentColor" stroke-width="16"/><path fill="none" stroke="currentColor" stroke-width="18" stroke-linecap="round" d="M98 60a38 38 0 1 0 0 76a38 38 0 0 0 0-76zM125 125l66 66M157 157l22-22M184 184l20-20"/></svg>`;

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
