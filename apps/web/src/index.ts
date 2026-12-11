// The Worker's entry: workerd refuses a main module whose named exports aren't handlers, so everything else lives in handler.ts.
import { checkAPIHealth, createHandler } from "./handler.ts";

const handle = createHandler({ cache: typeof caches === "undefined" ? undefined : caches.default });

export default {
  fetch: (request, env, ctx) => handle(request, env, ctx),
  scheduled: () => checkAPIHealth(),
} satisfies ExportedHandler<Env>;
