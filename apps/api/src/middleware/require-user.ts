import { createMiddleware } from "hono/factory";
import { RoleSchema } from "../auth/roles.ts";
import type { AppEnv, CurrentUser } from "../env.ts";
import type { AppError } from "../lib/errors.ts";
import { respondError } from "../lib/respond.ts";
import { err, ok, type Result } from "../lib/result.ts";

const signInAgain = { code: "auth_required", message: "Sign in to continue" } as const;

export const requireBearer = createMiddleware<AppEnv>(async (c, next) => {
  if (!/^Bearer \S+$/.test(c.req.header("authorization") ?? "")) return respondError(c, signInAgain);
  await next();
});

// The admin plugin's ban columns are on the user at runtime but missing from its inferred type.
export function isBanned(user: { readonly banned?: unknown; readonly banExpires?: unknown }, now: Date) {
  const expires =
    user.banExpires instanceof Date || typeof user.banExpires === "string" ? new Date(user.banExpires) : undefined;
  // A date too far ahead to parse compares false both ways, and must keep the ban.
  return user.banned === true && !(expires && expires <= now);
}

type AuthUser = Pick<CurrentUser, "id" | "name" | "email" | "createdAt"> & { readonly role?: string | null | undefined; readonly banned?: unknown; readonly banExpires?: unknown };

/** The account a verified credential names, unless it's banned or has no usable role: one rule for app sessions and agents' tokens. */
export function currentUserOf(user: AuthUser): Result<CurrentUser, AppError> {
  // A ban revokes sessions, but one created in a race with the ban must not keep working.
  if (isBanned(user, new Date())) return err({ code: "forbidden", message: "This account is disabled" });
  const role = RoleSchema.safeParse(user.role ?? "user");
  if (!role.success) return err({ code: "forbidden", message: "This account has no usable role" });
  return ok({ id: user.id, name: user.name, email: user.email, role: role.data, createdAt: user.createdAt });
}

export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const session = await c.var.auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return respondError(c, signInAgain);
  const user = currentUserOf(session.user);
  if (user.isErr()) return respondError(c, user.error);
  c.set("user", user.value);
  await next();
});
