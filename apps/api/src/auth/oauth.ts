import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { jwt } from "better-auth/plugins";
import { fetchPublic } from "../lib/public-fetch.ts";

export const MCP_SCOPES = ["offline_access", "spots:write"] as const;
export const MCP_WRITE_SCOPE = "spots:write";
export const CONNECT_PAGE_PATH = "/oauth/connect";

export const mcpResource = (apiOrigin: string) => `${apiOrigin}/mcp`;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
// Exact URLs only. Cursor's and Grok Bot's are the hosted ones in Cursor's client metadata (cursor.com/oauth/mcp-client.json).
const HOSTED_REDIRECTS = new Set([
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
  "https://chatgpt.com/connector_platform_oauth_redirect",
  "https://www.cursor.com/agents/mcp/oauth/callback",
  "https://www.cursor.com/bot/mcp/oauth/callback",
  "https://grok.com/connectors-oauth-exchange-code/",
]);

/** The redirect URIs we hand authorization codes to: hosted agents' callbacks and local ones (any port). */
export function isAllowedRedirect(uri: string): boolean {
  if (HOSTED_REDIRECTS.has(uri)) return true;
  try {
    const url = new URL(uri);
    return (url.protocol === "http:" || url.protocol === "https:") && LOOPBACK_HOSTS.has(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

const METADATA_MAX_BYTES = 64 * 1024;

/**
 * Client ID Metadata Documents for Workers: Better Auth's own transport is Node-only (it resolves DNS itself).
 * Never follows a redirect (CIMD forbids it); `fetchPublic` documents why a host check by name holds on Workers.
 */
export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input) => {
  const url = input instanceof Request ? input.url : input.toString();
  const fetched = await fetchPublic(url, { maxBytes: METADATA_MAX_BYTES, timeoutMs: 5000, maxRedirects: 0, accept: "application/json" });
  if (fetched.isErr()) {
    const status = fetched.error.kind === "status" ? fetched.error.status : 502;
    return new Response(null, { status });
  }
  return new Response(fetched.value.bytes, { status: 200, headers: { "content-type": fetched.value.contentType || "application/json" } });
};

export function oauthPlugins(apiOrigin: string) {
  return [
    jwt({ disableSettingJwtHeader: true }),
    mcp({
      resource: mcpResource(apiOrigin),
      scopes: [...MCP_SCOPES],
      loginPage: `${apiOrigin}${CONNECT_PAGE_PATH}`,
      // Approving on the phone is the consent; the page never asks twice.
      consentPage: `${apiOrigin}${CONNECT_PAGE_PATH}`,
      validateRedirectUri: (uri, _registered, registeredMatch) => registeredMatch && isAllowedRedirect(uri),
      accessTokenExpiresIn: 60 * 60,
      grantTypes: ["authorization_code", "refresh_token"],
      // Once per isolate: an auth instance is made per request, and per-instance seeding would query on every one.
      resourceSeedScope: "process",
    }),
    cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
  ];
}
