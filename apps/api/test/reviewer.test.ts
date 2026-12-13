import { describe, expect, test } from "bun:test";
import { signConsentGrant, verifyConsentGrant } from "../src/auth/connect-grants.ts";
import { reviewerCredentialsMatch } from "../src/auth/reviewer.ts";
import { createApp } from "../src/app.ts";
import { parseReviewerSettings } from "../src/lib/auth-settings.ts";
import { bindings, executionContext, limiter } from "./support.ts";

const password = "k3Vb0Zr7Qm2pWx9TnL4sHy6D";
const settings = { email: "review@openskatemap.app", password };
const secret = "test-secret-that-is-at-least-32-characters-long";

describe("reviewer sign-in", () => {
  test("is off unless both secrets are set and the password is long", () => {
    expect(parseReviewerSettings({})).toBeUndefined();
    expect(parseReviewerSettings({ REVIEWER_EMAIL: "review@openskatemap.app", REVIEWER_PASSWORD: "short-password" })).toBeUndefined();
    expect(parseReviewerSettings({ REVIEWER_EMAIL: " Review@OpenSkateMap.app ", REVIEWER_PASSWORD: password })).toEqual(settings);
  });

  test("matches only the configured email and password", async () => {
    expect(await reviewerCredentialsMatch(settings, "REVIEW@openskatemap.app ", password)).toBe(true);
    expect(await reviewerCredentialsMatch(settings, "review@openskatemap.app", `${password}x`)).toBe(false);
    expect(await reviewerCredentialsMatch(settings, "rider@openskatemap.app", password)).toBe(false);
    expect(await reviewerCredentialsMatch(settings, "", "")).toBe(false);
  });

  test("a consent grant holds only for its code, unaltered and unexpired", async () => {
    const now = Date.now();
    const grant = await signConsentGrant(secret, "ABCDEFGH", "reviewer-1", now);
    expect(await verifyConsentGrant(secret, "ABCDEFGH", grant, now)).toBe("reviewer-1");
    expect(await verifyConsentGrant(secret, "HGFEDCBA", grant, now)).toBeUndefined();
    expect(await verifyConsentGrant("another-secret-that-is-at-least-32-chars", "ABCDEFGH", grant, now)).toBeUndefined();
    expect(await verifyConsentGrant(secret, "ABCDEFGH", grant, now + 6 * 60 * 1000)).toBeUndefined();
    const [, expires, signature] = grant.split(".");
    expect(await verifyConsentGrant(secret, "ABCDEFGH", `${btoa("rider-2")}.${expires}.${signature}`, now)).toBeUndefined();
    expect(await verifyConsentGrant(secret, "ABCDEFGH", "not.a.grant", now)).toBeUndefined();
  });
});

describe("agent directories", () => {
  const app = createApp({ placeLookup: null });
  const request = (path: string, init: RequestInit, overrides: Record<string, unknown> = {}) => app.request(path, init, bindings(overrides), executionContext().ctx);

  test("OpenAI's domain challenge answers the token, or 404 while it's unset", async () => {
    expect((await request("/.well-known/openai-apps-challenge", {})).status).toBe(404);
    const answered = await request("/.well-known/openai-apps-challenge", {}, { OPENAI_APPS_CHALLENGE: "openai-token-123\n" });
    expect([answered.status, await answered.text()]).toEqual([200, "openai-token-123"]);
  });

  test("the API host answers a PNG favicon, the icon directories show", async () => {
    const icon = await request("/favicon.ico", {});
    const bytes = new Uint8Array(await icon.arrayBuffer());
    expect([icon.status, icon.headers.get("content-type"), [...bytes.slice(1, 4)]]).toEqual([200, "image/png", [0x50, 0x4e, 0x47]]);
  });

  test("anonymous MCP reads spend their own per-address budget before any database work; signed-in calls don't", async () => {
    const rpc = (headers: Record<string, string> = {}) => ({
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_spots", arguments: { query: "macba" } } }),
    });
    expect((await request("/mcp", rpc(), { MCP_LIMITER: limiter(false) })).status).toBe(429);
    expect((await request("/mcp", rpc(), { API_LIMITER: limiter(false) })).status).not.toBe(429);
    expect((await request("/mcp", rpc({ authorization: "Bearer token" }), { MCP_LIMITER: limiter(false) })).status).not.toBe(429);
  });
});
