import { rm } from "node:fs/promises";
import path from "node:path";
import { buildPages } from "../site/pages.ts";

const pagesDirectory = path.join(import.meta.dirname, "../.pages");

await rm(pagesDirectory, { recursive: true, force: true });
await buildPages(pagesDirectory);
