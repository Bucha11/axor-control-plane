// Moved to the shared client package (@axor/client). A relative re-export, not
// the alias, so Node-side consumers (e2e/jcs.spec.ts under Playwright) resolve
// it without the bundler.
export * from "../../packages/axor-client-ts/src/jcs.ts";
