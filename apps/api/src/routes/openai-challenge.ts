import { Hono } from "hono";
import type { AppEnv } from "../env.ts";

/** OpenAI's plugin directory checks domain ownership here; the token comes from its dashboard. */
export const openaiChallenge = new Hono<AppEnv>().get("/.well-known/openai-apps-challenge", (c) => {
  const token = c.env.OPENAI_APPS_CHALLENGE?.trim();
  if (!token) return c.text("Not found", 404);
  return c.text(token, 200, { "Cache-Control": "no-store" });
});
