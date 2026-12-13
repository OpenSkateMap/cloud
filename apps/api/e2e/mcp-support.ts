export async function pkce() {
  const verifier = `${crypto.randomUUID()}${crypto.randomUUID()}`;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  const challenge = btoa(String.fromCharCode(...digest)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  return { verifier, challenge };
}

export const rpc = (token: string | undefined, method: string, params: Record<string, unknown>) => ({
  method: "POST",
  headers: {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...(token && { authorization: `Bearer ${token}` }),
  },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
});

/** The JSON-RPC result inside a JSON or single-event SSE answer. */
export function resultOf(text: string): { content: { text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean } {
  const json = text.startsWith("event:") ? (/^data: (.*)$/m.exec(text)?.[1] ?? "") : text;
  return JSON.parse(json).result;
}
