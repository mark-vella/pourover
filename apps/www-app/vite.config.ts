import { defineConfig } from "vite";

import * as DevToolsVite from "@effect/ui-devtools/node/DevToolsVite";
import tailwindcss from "@tailwindcss/vite";

/** Vite configuration for the client web app with Tailwind CSS and Effect UI DevTools on port 4774. */
export default defineConfig({
  plugins: [tailwindcss(), DevToolsVite.plugin({ dispatch: true, port: 4774 })],
  optimizeDeps: {
    entries: ["src/entry.ts"],
  },
});
