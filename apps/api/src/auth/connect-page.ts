import { html, raw } from "hono/html";
import { renderSVG } from "uqr";

export const CONNECT_ASSETS = { stylesheet: "/oauth/connect.css", script: "/oauth/connect.js" } as const;

/** Only our own stylesheet and script run here: no inline style or script, so the policy never needs `unsafe-inline`. */
export const CONNECT_PAGE_POLICY =
  "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export const pageHeaders = {
  "Content-Type": "text/html; charset=utf-8",
  "Content-Security-Policy": CONNECT_PAGE_POLICY,
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "X-Robots-Tag": "noindex",
} as const;

export const connectStylesheet = `:root { color-scheme: light dark; --bg: #fff; --fg: #111; --muted: #6b6b6b; --rule: #e6e6e6; }
@media (prefers-color-scheme: dark) { :root { --bg: #0b0b0b; --fg: #f2f2f2; --muted: #9a9a9a; --rule: #262626; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 17px/1.5 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
main { max-width: 440px; margin: 0 auto; padding: max(24px, env(safe-area-inset-top)) 16px 32px; text-align: center; }
.wordmark { font-weight: 650; margin: 0 0 32px; }
h1 { font-size: 30px; line-height: 1.15; margin: 0 0 8px; letter-spacing: -0.01em; }
.lede { color: var(--muted); margin: 0 0 24px; }
.code { font: 600 32px/1.2 ui-monospace, "SF Mono", Menlo, monospace; letter-spacing: 0.08em; margin: 0 0 20px; }
.qr { width: 200px; height: 200px; margin: 0 auto 8px; border-radius: 12px; overflow: hidden; }
.qr svg { display: block; width: 100%; height: 100%; }
.hint { color: var(--muted); font-size: 15px; margin: 0 0 24px; }
.button { display: inline-block; padding: 12px 22px; border-radius: 999px; background: var(--fg); color: var(--bg); font-weight: 600; text-decoration: none; }
.status { min-height: 1.5em; margin: 24px 0 0; color: var(--muted); }
`;

export const connectScript = `"use strict";
(function () {
  var main = document.querySelector("main[data-status]");
  var status = document.getElementById("status");
  if (!main || !status) return;
  var lines = {
    approved: "Approved. Taking you back…",
    denied: "Turned down. Taking you back…",
    expired: "This code expired. Start connecting again from your agent.",
    failed: "Something went wrong. Start connecting again from your agent.",
  };
  function poll() {
    fetch(main.getAttribute("data-status"), { credentials: "same-origin", cache: "no-store" })
      .then(function (response) { return response.json(); })
      .then(function (answer) {
        if (answer.state === "pending") return setTimeout(poll, 2000);
        status.textContent = lines[answer.state] || lines.failed;
        if (answer.redirect) window.location.assign(answer.redirect);
      })
      .catch(function () { setTimeout(poll, 4000); });
  }
  setTimeout(poll, 2000);
})();
`;

function page(title: string, body: ReturnType<typeof html>) {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<title>${title}</title>
<link rel="stylesheet" href="${CONNECT_ASSETS.stylesheet}">
</head>
<body>
${body}
</body>
</html>`;
}

export interface ConnectPageInput {
  readonly clientName: string;
  readonly code: string;
  readonly displayCode: string;
  readonly webLink: string;
  readonly appLink: string;
  readonly statusUrl: string;
}

export function connectPage(input: ConnectPageInput) {
  const qr = renderSVG(input.webLink, { border: 1 });
  return page(
    "Approve on your phone · OpenSkateMap",
    html`<main data-status="${input.statusUrl}">
<p class="wordmark">OpenSkateMap</p>
<h1>Approve on your phone</h1>
<p class="lede">${input.clientName} wants to add spots, edits and videos to OpenSkateMap as you.</p>
<p class="code">${input.displayCode}</p>
<div class="qr" role="img" aria-label="QR code that opens this request in OpenSkateMap">${raw(qr)}</div>
<p class="hint">Scan with your phone's camera, or open the app on this device</p>
<a class="button" href="${input.appLink}">Open OpenSkateMap</a>
<p class="status" id="status" aria-live="polite">Waiting for your approval…</p>
</main>
<script src="${CONNECT_ASSETS.script}"></script>`,
  );
}

export function messagePage(title: string, message: string) {
  return page(
    `${title} · OpenSkateMap`,
    html`<main>
<p class="wordmark">OpenSkateMap</p>
<h1>${title}</h1>
<p class="lede">${message}</p>
</main>`,
  );
}
