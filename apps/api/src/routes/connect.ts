import { z } from "@hono/zod-openapi";
import { success } from "../lib/envelope.ts";
import { errorResponses } from "../lib/errors.ts";
import { createRouter } from "../lib/openapi-app.ts";
import { respondError } from "../lib/respond.ts";
import { answers, authedRoute } from "../lib/routes.ts";
import { limitWrites } from "../middleware/rate-limit.ts";
import { connectRequest, connections, decideConnect, normalizeConnectCode, revokeConnection } from "../services/connect.ts";

const ConnectCodeParams = z.object({
  code: z.string().min(8).max(16).openapi({ description: "The code the browser shows (`ABCD-EFGH`), with or without the dash" }),
});

const ConnectRequestSchema = z
  .object({
    clientName: z.string().openapi({ description: "The agent's name, as its own metadata states it" }),
    clientHost: z.string().optional().openapi({ description: "The host that publishes the agent's metadata (`claude.ai`): show it beside the name, which the agent chooses itself" }),
    redirectHost: z
      .string()
      .nullable()
      .optional()
      .openapi({ description: "Where the browser returns, when it isn't `clientHost` (`localhost` for an agent on the rider's computer)" }),
    clientUri: z.string().nullable().openapi({ description: "The agent's home page, as its own metadata states it" }),
    logoUri: z.string().nullable(),
    scopes: z.array(z.string()).openapi({ description: "What it asks for: `spots:write` adds spots, edits and videos as you; `offline_access` keeps it connected" }),
  })
  .openapi("ConnectRequest");

const ConnectionSchema = z
  .object({ id: z.string(), clientName: z.string(), createdAt: z.iso.datetime() })
  .openapi("Connection");

const noContent = (description: string) => ({ 204: { description }, ...errorResponses });

const getConnectRequestRoute = authedRoute({
  method: "get",
  path: "/v1/connect/{code}",
  operationId: "getConnectRequest",
  tags: ["account"],
  summary: "Which agent asks to connect with this code",
  description: "The code a browser shows while an AI agent (Claude, ChatGPT, …) asks to act as you. Unknown, decided or expired (10 minutes) codes answer 404.",
  request: { params: ConnectCodeParams },
  responses: answers(ConnectRequestSchema, "GetConnectRequestResponse", "The waiting request"),
});

const decide = (decision: "approve" | "deny") =>
  authedRoute(
    {
      method: "post",
      path: `/v1/connect/{code}/${decision}`,
      operationId: decision === "approve" ? "approveConnectRequest" : "denyConnectRequest",
      tags: ["account"],
      summary: decision === "approve" ? "Let the agent act as you" : "Turn the agent away",
      description:
        decision === "approve"
          ? "The browser that showed the code continues to the agent, which can then add spots, edits and videos as you until you revoke it in Settings. Single use; 404 once decided or expired."
          : "The browser that showed the code tells the agent it was refused. Single use; 404 once decided or expired.",
      request: { params: ConnectCodeParams },
      responses: noContent(decision === "approve" ? "Approved" : "Denied"),
    },
    limitWrites("profile"),
  );

const getConnectionsRoute = authedRoute({
  method: "get",
  path: "/v1/me/connections",
  operationId: "getConnections",
  tags: ["account"],
  summary: "AI agents you connected",
  description: "Newest first. Each can act as you until revoked.",
  responses: answers(z.array(ConnectionSchema), "GetConnectionsResponse", "Your connections"),
});

const revokeConnectionRoute = authedRoute(
  {
    method: "delete",
    path: "/v1/me/connections/{connectionId}",
    operationId: "revokeConnection",
    tags: ["account"],
    summary: "Disconnect an AI agent",
    description: "Its tokens stop working at once; connecting again needs a new approval. Another account's or an unknown id answers 404.",
    request: { params: z.object({ connectionId: z.string().min(1).max(64) }) },
    responses: noContent("Disconnected"),
  },
  limitWrites("profile"),
);

export const connect = createRouter()
  .openapi(getConnectRequestRoute, async (c) => {
    const found = await connectRequest(c.var.database.db, normalizeConnectCode(c.req.valid("param").code));
    if (found.isErr()) return respondError(c, found.error);
    return c.json(success(found.value), 200);
  })
  .openapi(decide("approve"), async (c) => {
    const decided = await decideConnect(c.var.database.db, normalizeConnectCode(c.req.valid("param").code), c.var.user.id, "approved");
    if (decided.isErr()) return respondError(c, decided.error);
    return c.body(null, 204);
  })
  .openapi(decide("deny"), async (c) => {
    const decided = await decideConnect(c.var.database.db, normalizeConnectCode(c.req.valid("param").code), c.var.user.id, "denied");
    if (decided.isErr()) return respondError(c, decided.error);
    return c.body(null, 204);
  })
  .openapi(getConnectionsRoute, async (c) => c.json(success(await connections(c.var.database.db, c.var.user.id)), 200))
  .openapi(revokeConnectionRoute, async (c) => {
    const revoked = await revokeConnection(c.var.database.db, c.var.user.id, c.req.valid("param").connectionId);
    if (revoked.isErr()) return respondError(c, revoked.error);
    return c.body(null, 204);
  });
