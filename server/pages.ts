/**
 * The sign-in pages: plain HTML with one inline style sheet. No script and nothing from another
 * host, so there is nothing a third party could change or observe.
 */
import { createHash } from "node:crypto";
import { renderSVG } from "uqr";

const STYLE = `
:root{color-scheme:light dark;--page:#fafafa;--card:#fff;--text:#18181b;--muted:#63636b;--line:#e4e4e7;--accent:#1f6f4a}
@media (prefers-color-scheme:dark){:root{--page:#18181b;--card:#222226;--text:#f4f4f5;--muted:#a1a1aa;--line:#3f3f46;--accent:#2f8f62}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--page);color:var(--text);font:16px/1.5 system-ui,sans-serif}
main{width:100%;max-width:28rem;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:24px}
h1{font-size:1.35rem;margin:0 0 12px}
p{margin:0 0 16px}
.muted{color:var(--muted);font-size:.9rem}
.strong{font-weight:600;overflow-wrap:anywhere}
.button{display:block;width:100%;border:0;border-radius:8px;padding:12px;background:var(--accent);color:#fff;font:600 1rem system-ui,sans-serif;text-align:center;text-decoration:none;cursor:pointer}
.link{display:block;user-select:all;-webkit-user-select:all;overflow-wrap:anywhere;border:1px dashed var(--line);border-radius:8px;padding:12px;margin:0 0 16px;font:.85rem ui-monospace,monospace}
.qr{display:block;width:100%;max-width:16rem;margin:0 auto 16px;background:#fff;border-radius:8px;padding:8px}
.qr svg{display:block;width:100%;height:auto}
`;

export const STYLE_HASH = `'sha256-${createHash("sha256").update(STYLE).digest("base64")}'`;

export const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );

export interface Page {
  language: "en" | "de";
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

export function render({ language, title, body }: Page): string {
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
<h1>${escapeHtml(title)}</h1>
${body.join("\n")}
</main></body>
</html>
`;
}
