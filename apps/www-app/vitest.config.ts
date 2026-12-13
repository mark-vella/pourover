import { defineConfig } from "vitest/config";

import { errorEquality } from "@pourover/vitest-config/errorEquality";
import { failEmptyRun } from "@pourover/vitest-config/failEmptyRun";
import { workerShare } from "@pourover/vitest-config/workerShare";

/** Vitest configuration for the client web app running happy-dom unit and component tests. */
export default defineConfig({
  plugins: [errorEquality(), failEmptyRun(), workerShare()],
  test: {
    root: import.meta.dirname,
    include: ["src/**/*.test.ts"],
    environment: "happy-dom",
    server: {
      deps: { inline: ["@alchemy.run/domain"] },
    },
  },
});
