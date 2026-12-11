import type { z } from "zod";
import { securityHeaders } from "../site/layout.ts";
import { site } from "../site/site.ts";

export type WorkerEnv = {
  ASSETS: { fetch(request: Request): Promise<Response> };
  API: { fetch(request: Request): Promise<Response> };
  IMAGES: Pick<ImagesBinding, "input" | "text">;
};

/** The API's answer at `path` read by `schema`, or undefined when it doesn't know it. */
export async function readAPI<T>(env: WorkerEnv, path: string, visitor: string | null, schema: z.ZodType<{ data: T }>): Promise<T | undefined> {
  // The visitor's address goes along, so the API's per-address limit counts them, not this Worker.
  const response = await env.API.fetch(new Request(`${site.api}${path}`, { headers: visitor ? { "cf-connecting-ip": visitor } : {} }));
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`The API answered ${response.status}`);
  return schema.parse(await response.json()).data;
}

export const pageHeaders = (seconds: number, options: { index?: boolean; map?: boolean; imageOrigins?: readonly string[] } = {}) => ({
  ...securityHeaders({ ...(options.map && { map: true }), ...(options.imageOrigins && { imageOrigins: options.imageOrigins }) }),
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": `public, max-age=${seconds}`,
  ...(options.index ? {} : { "X-Robots-Tag": "noindex" }),
});
