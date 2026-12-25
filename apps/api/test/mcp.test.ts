import { describe, expect, test } from "bun:test";
import { isAllowedRedirect } from "../src/auth/oauth.ts";
import { fetchPublic, isPublicHost } from "../src/lib/public-fetch.ts";
import { callsWriteTool } from "../src/routes/mcp.ts";
import { newConnectCode, normalizeConnectCode } from "../src/services/connect.ts";

describe("public URLs only", () => {
  test("loopback, private, link-local, reserved and local names are refused", () => {
    for (const host of ["localhost", "127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "[::1]", "[fd00::1]", "[fe80::1]", "[::ffff:127.0.0.1]", "printer.local", "api.internal", "intranet", "2130706433", "0x7f000001"]) {
      expect([host, isPublicHost(host)]).toEqual([host, false]);
    }
    for (const host of ["images.example.org", "8.8.8.8", "[2606:4700::1111]", "cdn.e2e.dev"]) expect([host, isPublicHost(host)]).toEqual([host, true]);
  });

  test("a redirect to a private host stops the fetch; the body is capped", async () => {
    const redirecting = async () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } });
    const options = { maxBytes: 8, timeoutMs: 1000, maxRedirects: 3, accept: "*/*" };
    expect((await fetchPublic("https://photos.e2e.dev/a.jpg", { ...options, fetcher: redirecting }))._unsafeUnwrapErr().kind).toBe("not_public");
    const big = async () => new Response(new Uint8Array(64));
    expect((await fetchPublic("https://photos.e2e.dev/a.jpg", { ...options, fetcher: big }))._unsafeUnwrapErr()).toEqual({ kind: "too_large", maxBytes: 8 });
    expect((await fetchPublic("http://photos.e2e.dev/a.jpg", options))._unsafeUnwrapErr().kind).toBe("not_public");
  });
});

describe("a public URL that misbehaves", () => {
  const options = { maxBytes: 64, timeoutMs: 50, maxRedirects: 3, accept: "*/*" };

  test("a redirect to an address that can't be parsed is refused", async () => {
    const fetcher = async () => new Response(null, { status: 302, headers: { location: "https://[bad" } });
    expect((await fetchPublic("https://photos.e2e.dev/a.jpg", { ...options, fetcher }))._unsafeUnwrapErr()).toEqual({ kind: "not_public", url: "https://[bad" });
  });

  test("a body that stalls past the timeout is unreachable", async () => {
    const fetcher = async (_: unknown, init?: RequestInit) =>
      new Response(new ReadableStream({ start: (stream) => init?.signal?.addEventListener("abort", () => stream.error(init.signal?.reason)) }));
    expect((await fetchPublic("https://photos.e2e.dev/a.jpg", { ...options, fetcher }))._unsafeUnwrapErr()).toEqual({ kind: "unreachable" });
  });
});

describe("OAuth redirects", () => {
  test("hosted agents' callbacks and loopback on any port; nothing else", () => {
    expect(isAllowedRedirect("https://claude.ai/api/mcp/auth_callback")).toBe(true);
    expect(isAllowedRedirect("https://chatgpt.com/connector_platform_oauth_redirect")).toBe(true);
    expect(isAllowedRedirect("https://www.cursor.com/agents/mcp/oauth/callback")).toBe(true);
    expect(isAllowedRedirect("https://www.cursor.com/bot/mcp/oauth/callback")).toBe(true);
    expect(isAllowedRedirect("https://grok.com/connectors-oauth-exchange-code/")).toBe(true);
    expect(isAllowedRedirect("https://grok.com/connectors-oauth-exchange-code/evil")).toBe(false);
    expect(isAllowedRedirect("cursor://anysphere.cursor-mcp/oauth/callback")).toBe(false);
    expect(isAllowedRedirect("http://127.0.0.1:61234/callback")).toBe(true);
    expect(isAllowedRedirect("http://localhost:3000/oauth")).toBe(true);
    expect(isAllowedRedirect("https://claude.ai.evil.example/api/mcp/auth_callback")).toBe(false);
    expect(isAllowedRedirect("https://evil.example/callback")).toBe(false);
    expect(isAllowedRedirect("http://user:pass@localhost/cb")).toBe(false);
  });
});

describe("connect codes", () => {
  test("eight unambiguous letters, read back however they're typed", () => {
    const code = newConnectCode();
    expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
    expect(normalizeConnectCode(`${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase())).toBe(code);
  });
});

describe("lazy sign-in", () => {
  const post = (body: unknown) => new Request("http://x/mcp", { method: "POST", body: JSON.stringify(body) });
  test("only a call to a rider's tool needs a token, in a batch too", async () => {
    expect(await callsWriteTool(post({ jsonrpc: "2.0", id: 1, method: "tools/list" }))).toBe(false);
    expect(await callsWriteTool(post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_spots" } }))).toBe(false);
    expect(await callsWriteTool(post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "add_spot" } }))).toBe(true);
    expect(await callsWriteTool(post([{ method: "tools/list" }, { method: "tools/call", params: { name: "my_contributions" } }]))).toBe(true);
    expect(await callsWriteTool(new Request("http://x/mcp", { method: "POST", body: "not json" }))).toBe(false);
  });
});
