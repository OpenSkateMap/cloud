import { html, raw } from "hono/html";
import { renderSVG } from "uqr";

import { appIconDataURL } from "./connect-icon.ts";

export const CONNECT_ASSETS = { stylesheet: "/oauth/connect.css", script: "/oauth/connect.js" } as const;
export const REVIEWER_PATH = "/oauth/connect/reviewer";
export const CONSENT_PATH = "/oauth/connect/consent";
export const EMAIL_PATH = "/oauth/connect/email";
export const EMAIL_VERIFY_PATH = `${EMAIL_PATH}/verify`;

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

/** The sign-in and consent forms post only to this origin; `same-origin` keeps their real Origin header (`no-referrer` sends `null`). */
export const formPageHeaders = {
  ...pageHeaders,
  "Content-Security-Policy": CONNECT_PAGE_POLICY.replace("form-action 'none'", "form-action 'self'"),
  "Referrer-Policy": "same-origin",
} as const;

export const connectStylesheet = `:root { color-scheme: light dark; --bg: #fff; --fg: #000; --secondary: #333; --muted: #6b6b6b; --rule: rgba(0, 0, 0, 0.08); --panel-shadow: 0 10px 30px rgba(0, 0, 0, 0.1); }
@media (prefers-color-scheme: dark) { :root { --bg: #000; --fg: #fff; --secondary: #d0d0d0; --muted: #8e8e93; --rule: rgba(255, 255, 255, 0.12); --panel-shadow: none; } }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; min-height: 100vh; min-height: 100dvh; display: flex; flex-direction: column; background: var(--bg); color: var(--fg); font: 16px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { flex: 1; width: 100%; max-width: 400px; margin: 0 auto; padding: max(56px, env(safe-area-inset-top)) 20px 32px; text-align: center; }
.icon { display: block; width: 64px; height: 64px; margin: 0 auto 24px; border-radius: 14px; }
h1 { font-size: 34px; line-height: 1.1; font-weight: 700; letter-spacing: -0.03em; margin: 0 0 12px; }
.origin { font-size: 15px; color: var(--muted); margin: -4px 0 12px; overflow-wrap: anywhere; }
.lede { font-size: 17px; color: var(--secondary); margin: 0 0 32px; }
.qr { width: 216px; margin: 0 auto 28px; padding: 12px; border-radius: 20px; background: #fff; box-shadow: var(--panel-shadow), 0 0 0 1px var(--rule); }
.qr svg { display: block; width: 100%; height: auto; }
.steps { list-style: none; counter-reset: step; padding: 0; margin: 0 auto; text-align: left; display: grid; gap: 12px; width: fit-content; }
.steps li { counter-increment: step; display: flex; align-items: center; gap: 12px; }
.steps li::before { content: counter(step); flex: none; width: 24px; height: 24px; border-radius: 50%; background: var(--fg); color: var(--bg); font-size: 13px; font-weight: 600; line-height: 24px; text-align: center; }
.button { display: none; width: 100%; padding: 15px 22px; border-radius: 999px; background: var(--fg); color: var(--bg); font-size: 17px; font-weight: 600; text-decoration: none; }
.status { display: flex; justify-content: center; align-items: center; gap: 10px; min-height: 1.45em; margin: 32px 0 0; color: var(--muted); }
.status::before { content: ""; width: 14px; height: 14px; border-radius: 50%; border: 2px solid var(--rule); border-top-color: var(--muted); animation: spin 0.9s linear infinite; }
.status.done::before { display: none; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .status::before { animation: none; } }
@media (hover: none) and (pointer: coarse) { .qr, .steps { display: none; } .button { display: block; } }
.sign-in { display: grid; gap: 12px; margin: 0 0 32px; }
a.action { display: block; text-align: center; text-decoration: none; }
.action svg { width: 18px; height: 18px; margin-right: 8px; vertical-align: -3px; }
.divider { display: flex; align-items: center; gap: 12px; margin: 0 0 28px; font-size: 15px; color: var(--muted); }
.divider::before, .divider::after { content: ""; flex: 1; height: 1px; background: var(--rule); }
.reviewer { margin: 24px 0 0; font-size: 13px; }
.reviewer a { color: var(--muted); text-decoration: none; }
.reviewer a:hover { text-decoration: underline; }
form { display: grid; gap: 14px; text-align: left; }
label { display: grid; gap: 6px; font-size: 15px; color: var(--secondary); }
input { font: inherit; padding: 13px 16px; border-radius: 12px; border: 1px solid var(--rule); background: var(--bg); color: var(--fg); }
.action { font: inherit; font-size: 17px; font-weight: 600; width: 100%; padding: 15px 22px; border: 0; border-radius: 999px; background: var(--fg); color: var(--bg); cursor: pointer; }
.action.quiet { background: transparent; color: var(--fg); box-shadow: inset 0 0 0 1px var(--rule); }
.error { color: #d70015; margin: -16px 0 24px; }
@media (prefers-color-scheme: dark) { .error { color: #ff6961; } }
.grants { text-align: left; margin: -16px 0 32px; padding-left: 22px; color: var(--secondary); }
footer { padding: 16px 20px max(20px, env(safe-area-inset-bottom)); text-align: center; font-size: 13px; color: var(--muted); }
footer a { color: inherit; text-decoration: none; }
footer a:hover { text-decoration: underline; }
`;

export const connectScript = `"use strict";
(function () {
  var main = document.querySelector("main[data-status]");
  var status = document.getElementById("status");
  if (!main || !status) return;
  var lines = {
    approved: "Connected. Taking you back…",
    denied: "Not connected. Taking you back…",
    expired: "This request expired. Connect again from your agent.",
    failed: "Something went wrong. Connect again from your agent.",
  };
  function poll() {
    fetch(main.getAttribute("data-status"), { credentials: "same-origin", cache: "no-store" })
      .then(function (response) { return response.json(); })
      .then(function (answer) {
        if (answer.state === "pending") return setTimeout(poll, 2000);
        status.textContent = lines[answer.state] || lines.failed;
        status.classList.add("done");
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
<footer><a href="https://openskatemap.app/terms">Terms of Use</a> · <a href="https://openskatemap.app/privacy">Privacy Policy</a></footer>
</body>
</html>`;
}

export interface ConnectPageInput {
  readonly code: string;
  readonly clientName: string;
  readonly clientHost: string;
  readonly redirectHost: string | null;
  /** Shown only while the reviewer sign-in is configured. */
  readonly reviewerLink: string | undefined;
  readonly webLink: string;
  readonly appLink: string;
  readonly statusUrl: string;
  /** The web sign-ins that are configured. */
  readonly webSignIn: { readonly apple: boolean; readonly google: boolean };
  readonly signInLink: (provider: "apple" | "google") => string;
  /** Why the last web sign-in didn't go through. */
  readonly error?: string | undefined;
}

const appleLogo = raw(
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701"/></svg>',
);
const googleLogo = raw(
  '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>',
);

const icon = html`<img class="icon" src="${appIconDataURL}" alt="" width="64" height="64">`;

const origin = (client: { clientHost: string; redirectHost: string | null }) =>
  html`<p class="origin">${client.redirectHost === null ? client.clientHost : `${client.clientHost}, returns to ${client.redirectHost}`}</p>`;

export function connectPage(input: ConnectPageInput) {
  const qr = renderSVG(input.webLink, { border: 0 });
  return page(
    `Connect ${input.clientName} · OpenSkateMap`,
    html`<main data-status="${input.statusUrl}">
${icon}
<h1>Connect ${input.clientName}</h1>
${origin(input)}
<p class="lede">${input.clientName} will add and edit spots on OpenSkateMap as you. You can disconnect it anytime in the app.</p>
${input.error === undefined ? "" : html`<p class="error" role="alert">${input.error}</p>`}
<div class="sign-in">
${input.webSignIn.apple ? html`<a class="action" href="${input.signInLink("apple")}">${appleLogo}Continue with Apple</a>` : ""}
${input.webSignIn.google ? html`<a class="action quiet" href="${input.signInLink("google")}">${googleLogo}Continue with Google</a>` : ""}
<form method="post" action="${EMAIL_PATH}">
<input type="hidden" name="code" value="${input.code}">
<input type="email" name="email" placeholder="Email" aria-label="Email" autocomplete="email" required>
<button class="action quiet" type="submit">Continue with Email</button>
</form>
</div>
<p class="divider">or allow it in the app</p>
<div class="qr" role="img" aria-label="QR code that opens this request in OpenSkateMap">${raw(qr)}</div>
<ol class="steps">
<li>Scan the QR code with your iPhone camera</li>
<li>Tap Allow in OpenSkateMap</li>
</ol>
<a class="button" href="${input.appLink}">Open OpenSkateMap</a>
<p class="status" id="status" aria-live="polite">Waiting for you to allow…</p>
${input.reviewerLink === undefined ? "" : html`<p class="reviewer"><a href="${input.reviewerLink}">Reviewer sign-in</a></p>`}
</main>
<script src="${CONNECT_ASSETS.script}"></script>`,
  );
}

export function messagePage(title: string, message: string) {
  return page(
    `${title} · OpenSkateMap`,
    html`<main>
${icon}
<h1>${title}</h1>
<p class="lede">${message}</p>
</main>`,
  );
}

const GRANT_LINES: Record<string, (name: string) => string> = {
  "spots:write": (name) => `Add spots, edits and videos as ${name}`,
  offline_access: () => "Stay connected until you disconnect it",
};

export function reviewerSignInPage(input: { code: string; email?: string; failed: boolean }) {
  return page(
    "Reviewer sign-in · OpenSkateMap",
    html`<main>
${icon}
<h1>Reviewer sign-in</h1>
<p class="lede">For app directory reviewers. Riders allow agents in the OpenSkateMap app.</p>
${input.failed ? html`<p class="error" role="alert">That email and password don't match.</p>` : ""}
<form method="post" action="${REVIEWER_PATH}">
<input type="hidden" name="code" value="${input.code}">
<label>Email <input type="email" name="email" value="${input.email ?? ""}" autocomplete="username" required></label>
<label>Password <input type="password" name="password" autocomplete="current-password" required></label>
<button class="action" type="submit">Sign In</button>
</form>
</main>`,
  );
}

export interface ConsentInput {
  readonly code: string;
  readonly grant: string;
  readonly clientName: string;
  readonly clientHost: string;
  readonly redirectHost: string | null;
  readonly scopes: readonly string[];
  readonly accountName: string;
}

/** What approving in the app shows, as a form: the agent, its host and what it may do. */
export function consentPage(input: ConsentInput) {
  const grants = Object.entries(GRANT_LINES).flatMap(([scope, line]) => (input.scopes.includes(scope) ? [line(input.accountName)] : []));
  return page(
    `Connect ${input.clientName} · OpenSkateMap`,
    html`<main>
${icon}
<h1>Connect ${input.clientName}</h1>
${origin(input)}
<p class="lede">${input.clientName} will be able to:</p>
<ul class="grants">${grants.map((line) => html`<li>${line}</li>`)}</ul>
<form method="post" action="${CONSENT_PATH}">
<input type="hidden" name="code" value="${input.code}">
<input type="hidden" name="grant" value="${input.grant}">
<button class="action" type="submit" name="decision" value="allow">Allow</button>
<button class="action quiet" type="submit" name="decision" value="deny">Don't Allow</button>
</form>
</main>`,
  );
}

/** After a browser sign-in decides: the connect script claims the decision, as it does after a phone approves. */
export function decidedPage(clientName: string, statusUrl: string) {
  return page(
    `Connect ${clientName} · OpenSkateMap`,
    html`<main data-status="${statusUrl}">
${icon}
<h1>Connect ${clientName}</h1>
<p class="status" id="status" aria-live="polite">Finishing…</p>
</main>
<script src="${CONNECT_ASSETS.script}"></script>`,
  );
}

export function emailCodePage(input: { code: string; email: string; failed: boolean; note?: string | undefined }) {
  return page(
    "Check your email · OpenSkateMap",
    html`<main>
${icon}
<h1>Check your email</h1>
<p class="lede">Enter the 6-digit code we sent to ${input.email}.</p>
${input.failed ? html`<p class="error" role="alert">That code is wrong or has expired.</p>` : input.note === undefined ? "" : html`<p class="error" role="alert">${input.note}</p>`}
<form method="post" action="${EMAIL_VERIFY_PATH}">
<input type="hidden" name="code" value="${input.code}">
<input type="hidden" name="email" value="${input.email}">
<label>Code <input type="text" name="otp" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required></label>
<button class="action" type="submit">Continue</button>
</form>
</main>`,
  );
}
