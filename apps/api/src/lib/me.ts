import { z } from "@hono/zod-openapi";
import { RoleSchema } from "../auth/roles.ts";
import type { CurrentUser } from "../env.ts";
import { parsePushSettings, signPushIdentity } from "./buzzkit.ts";
import { CuratorInviteSchema, CuratorProgressSchema } from "./contributor-schemas.ts";
import { SIGN_IN_PROVIDERS, type SignInMethod } from "../services/sign-in-methods.ts";

export const SignInMethodSchema = z
  .object({
    provider: z.enum(SIGN_IN_PROVIDERS),
    email: z.string().nullable().openapi({ description: "The address this sign-in uses, when known (Apple's may be a relay)" }),
  })
  .openapi("SignInMethod");

export const SignInMethodsSchema = z.array(SignInMethodSchema).openapi({ description: "Oldest first" });

export const MeSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    role: RoleSchema,
    createdAt: z.iso.datetime(),
    pushIdentity: z.string().nullable().openapi({
      description: "Pass to BuzzKit's identify as `identityHash` (the id is `id`); null while push isn't set up",
    }),
    curatorInvite: CuratorInviteSchema.nullable().optional().openapi({ description: "Set while you may apply to curate a city (`POST /v1/me/curator-applications`)" }),
    curatorProgress: CuratorProgressSchema.nullable().optional(),
    signInMethods: SignInMethodsSchema.optional(),
  })
  .openapi("Me");

export type Me = z.infer<typeof MeSchema>;

export async function toMe(
  user: CurrentUser,
  env: unknown,
  curator: Pick<Me, "curatorInvite" | "curatorProgress">,
  signInMethods: readonly SignInMethod[],
): Promise<Me> {
  const push = parsePushSettings(env);
  return {
    ...curator,
    signInMethods: [...signInMethods],
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    createdAt: user.createdAt.toISOString(),
    pushIdentity: push ? await signPushIdentity(user.id, push.identitySecret) : null,
  };
}
