// `node --test test/` (and `node --test packages/axor-client-ts/test/` from the
// repository root) hands Node the directory, which it loads as a module — this
// one. It runs every *.test.ts beside it; Node 22 strips their types natively.
import { readdirSync } from "node:fs";

const here = new URL(".", import.meta.url);
for (const f of readdirSync(here).filter((n) => n.endsWith(".test.ts")).sort()) {
  await import(new URL(f, here).href);
}
