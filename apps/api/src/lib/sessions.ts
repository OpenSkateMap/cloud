import { schema } from "@openskatemap/db";
import { eq } from "drizzle-orm";
import type { Context } from "hono";
import { RoleSchema } from "../auth/roles.ts";
import type { AppEnv } from "../env.ts";
import { isBanned } from "../middleware/require-user.ts";
import { cancelAppleAccountDeletion } from "../services/apple-account-events.ts";
import { curatorStanding } from "../services/curators.ts";
import { signInMethods } from "../services/sign-in-methods.ts";
import { success } from "./envelope.ts";
import { toMe } from "./me.ts";
import { respondError } from "./respond.ts";

const somethingWrong = { code: "internal_error", message: "Something went wrong on our side" } as const;

async function loadUser(c: Context<AppEnv>, userId: string) {
  const [row] = await c.var.database.db.select().from(schema.user).where(eq(schema.user.id, userId));
  return row;
}

/** The sign-in answer for a session Better Auth already opened. */
export async function sessionAnswer(c: Context<AppEnv>, token: string, userId: string) {
  const { db } = c.var.database;
  const row = await loadUser(c, userId);
  if (!row) return respondError(c, somethingWrong);
  const me = { ...row, role: RoleSchema.parse(row.role ?? "user") };
  await cancelAppleAccountDeletion(db, row.id);
  return c.json(success({ token, user: await toMe(me, c.env, await curatorStanding(db, me), await signInMethods(db, row.id)) }), 200);
}

/** Opens a session for an account our own sign-in routes found or made. */
export async function openSession(c: Context<AppEnv>, userId: string) {
  const row = await loadUser(c, userId);
  if (!row) return respondError(c, somethingWrong);
  // Better Auth's ban check runs only inside its own endpoints, not for sessions made in-process.
  if (isBanned(row, new Date())) return respondError(c, { code: "forbidden", message: "This account is disabled" });
  const context = await c.var.auth.$context;
  const session = await context.internalAdapter.createSession(userId, false, {
    ipAddress: c.req.header("cf-connecting-ip") ?? "",
    userAgent: c.req.header("user-agent") ?? "",
  });
  return sessionAnswer(c, session.token, userId);
}
