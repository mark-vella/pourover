import { defineConfig } from "vite";

import * as DevToolsVite from "@effect/ui-devtools/node/DevToolsVite";
import tailwindcss from "@tailwindcss/vite";

/** Vite configuration for the backoffice web app, pinning DevTools MCP to port 4775 so `www-app` can run beside it. */
export default defineConfig({
  plugins: [tailwindcss(), DevToolsVite.plugin({ dispatch: true, port: 4775 })],
  optimizeDeps: {
    entries: ["src/entry.ts"],
  },
});
