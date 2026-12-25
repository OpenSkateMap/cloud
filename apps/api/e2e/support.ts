import { z } from "@hono/zod-openapi";
import { type Database, schema } from "@openskatemap/db";
import { createApp } from "../src/app.ts";
import { bindings, executionContext } from "../test/support.ts";

// `bun test --parallel` numbers its workers from 1; `{worker}` in the URL gives each one its own database.
export const e2eUrl = process.env.E2E_DATABASE_URL?.replace("{worker}", process.env.BUN_TEST_WORKER_ID ?? "1");

export const photosBucket = (() => {
  const objects = new Map<string, { bytes: Uint8Array; contentType: string | undefined }>();
  return {
    objects,
    async put(key: string, value: Uint8Array, options?: { httpMetadata?: { contentType?: string } }) {
      objects.set(key, { bytes: value, contentType: options?.httpMetadata?.contentType });
      return { key };
    },
    async delete(keys: string | string[]) {
      for (const key of [keys].flat()) objects.delete(key);
    },
  };
})();

// Nothing finds cities by calling out unless a suite passes its own lookup (`city-places.test.ts`).
const app = createApp({ placeLookup: null });
const env = bindings({ HYPERDRIVE: { connectionString: e2eUrl }, PHOTOS: photosBucket });

export async function call(path: string, init: RequestInit = {}, extraBindings: Record<string, unknown> = {}, via: ReturnType<typeof createApp> = app) {
  const { ctx, settle } = executionContext();
  const response = await via.request(path, init, { ...env, ...extraBindings }, ctx);
  const text = await response.text();
  const body: unknown = text ? JSON.parse(text) : null;
  await settle();
  return { status: response.status, headers: response.headers, body: body as { ok: boolean; data?: Record<string, unknown>; error?: { code: string } } };
}

export async function read<T extends z.ZodType>(data: T, path: string, init: RequestInit = {}): Promise<z.infer<T>> {
  const { status, body } = await call(path, init);
  if (status !== 200) throw new Error(`${path} answered ${status}: ${JSON.stringify(body)}`);
  return data.parse(z.object({ ok: z.literal(true), data: z.unknown() }).parse(body).data);
}

export async function createRider(db: Database, name = "E2E Rider") {
  const userId = `e2e-${crypto.randomUUID()}`;
  const token = crypto.randomUUID().replaceAll("-", "");
  const now = new Date();
  await db.insert(schema.user).values({ id: userId, name, email: `${userId}@example.com`, role: "user", createdAt: now, updatedAt: now });
  await db.insert(schema.session).values({
    id: `s-${userId}`,
    token,
    userId,
    expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
    createdAt: now,
    updatedAt: now,
  });
  return { userId, name, bearer: { authorization: `Bearer ${token}` } };
}

const pushOrigin = "https://push.e2e.invalid";
const pushBindings = { BUZZKIT_API_URL: pushOrigin, BUZZKIT_API_KEY: "bk_ws_e2e", BUZZKIT_IDENTITY_SECRET: "e2e-identity-secret" };

export interface SentPush {
  readonly idempotencyKey: string | null;
  readonly to?: string[];
  readonly title: string;
  readonly body: string;
  readonly [field: string]: unknown;
}

/** `call` with push configured; every message the request sends lands in `sent` instead of BuzzKit. */
export function pushRecorder() {
  const sent: SentPush[] = [];
  const recordingCall = async (path: string, init: RequestInit = {}) => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, request?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.origin !== pushOrigin) return realFetch(input, request);
      sent.push({ idempotencyKey: new Headers(request?.headers).get("idempotency-key"), ...JSON.parse(String(request?.body)) });
      return Response.json({ ok: true, data: {} });
    }) as typeof fetch;
    try {
      return await call(path, init, pushBindings);
    } finally {
      globalThis.fetch = realFetch;
    }
  };
  return { sent, call: recordingCall };
}
