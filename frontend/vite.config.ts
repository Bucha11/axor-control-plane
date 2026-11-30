import { defineConfig, searchForWorkspaceRoot } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    // the shared client, as source (packages/axor-client-ts; tsconfig `paths`)
    alias: [
      { find: /^@axor\/client$/, replacement: resolve(__dirname, "../packages/axor-client-ts/src/index.ts") },
      { find: /^@axor\/client\/(.*)$/, replacement: resolve(__dirname, "../packages/axor-client-ts/src") + "/$1" },
    ],
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        demo: resolve(__dirname, "demo.html"),
      },
    },
  },
  server: {
    // the dev server may serve the shared client from outside this folder
    // (the default allow list, plus the package)
    fs: {
      allow: [searchForWorkspaceRoot(__dirname), resolve(__dirname, "../packages/axor-client-ts")],
    },
    proxy: {
      "/v1": "http://127.0.0.1:8400",
      // Same hop as nginx in the built image: the proxy's control surface has
      // its own credential, and it is attached HERE rather than held by the
      // browser. Without this, `AXOR_PROXY_TOKEN` broke `pnpm dev` exactly as
      // it broke the deployed UI.
      "/axor": {
        target: "http://127.0.0.1:8401",
        headers: process.env.AXOR_PROXY_TOKEN
          ? { Authorization: `Bearer ${process.env.AXOR_PROXY_TOKEN}` }
          : undefined,
      },
      // Same as nginx: strip the /identity prefix so it reaches /v1/* there.
      "/identity": {
        target: "http://127.0.0.1:8402",
        rewrite: (path) => path.replace(/^\/identity/, ""),
      },
    },
  },
});
