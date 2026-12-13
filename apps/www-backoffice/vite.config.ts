import { defineConfig } from "vite";

import * as DevToolsVite from "@effect/ui-devtools/node/DevToolsVite";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  // The DevTools MCP server takes its own port, so the www-app's can run beside it.
  plugins: [tailwindcss(), DevToolsVite.plugin({ dispatch: true, port: 4775 })],
  optimizeDeps: {
    entries: ["src/entry.ts"],
  },
});
