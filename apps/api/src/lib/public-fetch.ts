import { err, ok, type Result } from "./result.ts";

export type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".test", ".invalid", ".example"];

function ipv4Octets(host: string): number[] | undefined {
  const parts = host.split(".");
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) return undefined;
  const octets = parts.map(Number);
  return octets.every((octet) => octet <= 255) ? octets : undefined;
}

function isPublicIpv4([a = 0, b = 0]: number[]): boolean {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && (b === 168 || b === 0)) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  return true;
}

/** A host name or IP literal a public URL may name: no loopback, private, link-local or reserved space, no local names. */
export function isPublicHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host === "" || host === "localhost" || BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false;
  if (host.startsWith("[")) {
    const address = host.slice(1, -1);
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address)?.[1];
    if (mapped) return isPublicIpv4(ipv4Octets(mapped) ?? [0]);
    // Only global unicast (2000::/3) is public; the rest is loopback, link-local, unique-local or reserved.
    return /^[23][0-9a-f]{0,3}:/.test(address) && !address.startsWith("2001:db8:") && !address.startsWith("2002:");
  }
  const octets = ipv4Octets(host);
  if (octets) return isPublicIpv4(octets);
  if (/^[\d.]+$/.test(host) || /^0x/i.test(host)) return false;
  return host.includes(".");
}

export type PublicFetchFailure =
  | { readonly kind: "not_public"; readonly url: string }
  | { readonly kind: "too_many_redirects" }
  | { readonly kind: "too_large"; readonly maxBytes: number }
  | { readonly kind: "status"; readonly status: number }
  | { readonly kind: "unreachable" };

export interface PublicFetchOptions {
  readonly maxBytes: number;
  readonly timeoutMs: number;
  readonly maxRedirects: number;
  readonly accept: string;
  readonly fetcher?: Fetch;
}

export interface PublicFetched {
  readonly bytes: Uint8Array;
  readonly contentType: string;
  readonly url: string;
}

function publicUrl(raw: string, base?: URL): URL | undefined {
  try {
    const url = new URL(raw, base);
    if (url.protocol !== "https:" || url.username || url.password || !isPublicHost(url.hostname)) return undefined;
    return url;
  } catch {
    return undefined;
  }
}

async function readCapped(body: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array | undefined> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * GET an HTTPS URL on a public host, following at most `maxRedirects` redirects and checking every hop's host.
 * The host check sees names, not resolved addresses: a Worker's fetch leaves through Cloudflare's network and
 * has no private network to reach, so a name resolving to a private address goes nowhere of ours.
 */
export async function fetchPublic(raw: string, options: PublicFetchOptions): Promise<Result<PublicFetched, PublicFetchFailure>> {
  const fetcher = options.fetcher ?? fetch;
  let url = publicUrl(raw);
  if (!url) return err({ kind: "not_public", url: raw });
  for (let hop = 0; ; hop += 1) {
    let response: Response;
    try {
      response = await fetcher(url, {
        redirect: "manual",
        headers: { accept: options.accept, "user-agent": "OpenSkateMap/1.0 (+https://openskatemap.app)" },
        signal: AbortSignal.timeout(options.timeoutMs),
      });
    } catch {
      return err({ kind: "unreachable" });
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location || hop >= options.maxRedirects) return err({ kind: "too_many_redirects" });
      const next = publicUrl(location, url);
      if (!next) return err({ kind: "not_public", url: location });
      url = next;
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return err({ kind: "status", status: response.status });
    }
    if (Number(response.headers.get("content-length") ?? 0) > options.maxBytes) {
      await response.body.cancel();
      return err({ kind: "too_large", maxBytes: options.maxBytes });
    }
    let bytes: Uint8Array | undefined;
    try {
      bytes = await readCapped(response.body, options.maxBytes);
    } catch {
      return err({ kind: "unreachable" });
    }
    if (!bytes) return err({ kind: "too_large", maxBytes: options.maxBytes });
    return ok({ bytes, contentType: response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "", url: url.href });
  }
}
