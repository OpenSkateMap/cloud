import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { MCP_WRITE_SCOPE, mcpResource } from "../auth/oauth.ts";
import type { AppEnv, CurrentUser } from "../env.ts";
import { parseAuthSettings } from "../lib/auth-settings.ts";
import { clientKey } from "../middleware/rate-limit.ts";
import { currentUserOf } from "../middleware/require-user.ts";
import { withAuth } from "../middleware/with-auth.ts";
import { withDatabase } from "../middleware/with-database.ts";
import { buildMcpServer, WRITE_TOOLS } from "../mcp/tools.ts";
import { isConnected } from "../services/connect.ts";
import type { PlaceLookup } from "../lib/nominatim.ts";

const MAX_BODY = 256 * 1024;

const rpcError = (status: number, message: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

/** Whether the body calls a tool that acts as a rider: those need a token, so an anonymous call starts sign-in (401). */
export async function callsWriteTool(request: Request): Promise<boolean> {
  let body: unknown;
  try {
    body = await request.clone().json();
  } catch {
    return false;
  }
  return [body].flat().some((message) => {
    if (typeof message !== "object" || message === null) return false;
    const { method, params } = message as { method?: unknown; params?: { name?: unknown } };
    return method === "tools/call" && typeof params?.name === "string" && WRITE_TOOLS.has(params.name);
  });
}

async function serve(c: Context<AppEnv>, request: Request, user: CurrentUser | undefined) {
  // The services' helpers (analytics among them) read the rider from the context, as on the app's routes.
  if (user) c.set("user", user);
  const spendWrite = async () => user !== undefined && (await c.env.WRITE_LIMITER.limit({ key: `contributions:${user.id}` })).success;
  // A fresh server per request, as the stateless transport expects; 2025-era clients get the stateless fallback.
  const handler = createMcpHandler(() => buildMcpServer({ c, user, spendWrite }), {
    legacy: "stateless",
    maxRequestBodySize: MAX_BODY,
    onerror: (error) => console.error("MCP request failed", { name: error.name }),
  });
  const response = await handler.fetch(request);
  // The 2025 fallback streams its answer; read it whole so the tools finish before the request's connection closes.
  return new Response(await response.text(), response);
}

const hasBearer = (c: Context<AppEnv>) => /^Bearer\s/i.test(c.req.header("authorization") ?? "");

/**
 * Anonymous reads, before any database work. Behind an agent platform everyone's calls come from a few addresses,
 * so they get their own budget per address, sized for a platform's, apart from the app's public routes.
 */
const anonymousBudget = createMiddleware<AppEnv>(async (c, next) => {
  if (!hasBearer(c) && !(await callsWriteTool(c.req.raw))) {
    const key = clientKey(c.req.header("cf-connecting-ip") ?? "unknown");
    if (!(await c.env.MCP_LIMITER.limit({ key })).success) return rpcError(429, "Too many requests in a short time", { "Retry-After": "60" });
  }
  await next();
});

export function mcpRoutes(placeLookup: PlaceLookup | null) {
  return new Hono<AppEnv>()
    .on(["GET", "DELETE"], "/mcp", () => new Response("Method not allowed.", { status: 405, headers: { Allow: "POST" } }))
    .post(
      "/mcp",
      bodyLimit({ maxSize: MAX_BODY, onError: () => rpcError(413, "The request body is too large") }),
      anonymousBudget,
      withDatabase,
      withAuth,
      async (c) => {
        c.set("placeLookup", placeLookup);
        const settings = parseAuthSettings(c.env);
        if (!settings) return rpcError(500, "Something went wrong on our side");
        const writes = await callsWriteTool(c.req.raw);
        if (!hasBearer(c) && !writes) return serve(c, c.req.raw, undefined);
        const resource = mcpResource(settings.apiOrigin);
        const protectedHandler = requireMcpAuth(
          c.var.auth,
          async (request, claims) => {
            const userId = typeof claims.sub === "string" ? claims.sub : "";
            const clientId = typeof claims.azp === "string" ? claims.azp : "";
            const { db } = c.var.database;
            if (!(await isConnected(db, userId, clientId))) {
              return rpcError(401, "This connection was revoked; connect again", {
                "WWW-Authenticate": `Bearer error="invalid_token", resource_metadata="${settings.apiOrigin}/.well-known/oauth-protected-resource/mcp", scope="${MCP_WRITE_SCOPE}"`,
              });
            }
            const authUser = await (await c.var.auth.$context).internalAdapter.findUserById(userId);
            if (!authUser) return rpcError(401, "This account no longer exists");
            const user = currentUserOf(authUser);
            if (user.isErr()) return rpcError(403, user.error.message);
            // Per rider and agent: one agent's burst never stalls the rider's app or their other agents.
            if (!(await c.env.API_LIMITER.limit({ key: `mcp:${user.value.id}:${clientId}` })).success) {
              return rpcError(429, "Too many requests in a short time", { "Retry-After": "60" });
            }
            return serve(c, request, user.value);
          },
          { resource, challengeScopes: [MCP_WRITE_SCOPE], ...(writes && { requiredScopes: [MCP_WRITE_SCOPE] }) },
        );
        return protectedHandler(c.req.raw);
      },
    );
}
