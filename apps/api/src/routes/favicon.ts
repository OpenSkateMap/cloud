import { Hono } from "hono";
import type { AppEnv } from "../env.ts";
import { appIconPNGBytes } from "../lib/app-icon.ts";

/** Agent directories show the server's favicon, looked up on the MCP server's own host. */
export const favicon = new Hono<AppEnv>().get("/favicon.ico", (c) =>
  c.body(appIconPNGBytes(), 200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" }),
);
