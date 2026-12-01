import { defineConfig } from "vitest/config";

import { errorEquality } from "@pourover/vitest-config/errorEquality";
import { failEmptyRun } from "@pourover/vitest-config/failEmptyRun";
import { workerShare } from "@pourover/vitest-config/workerShare";

export default defineConfig({
  plugins: [errorEquality(), failEmptyRun(), workerShare()],
  test: {
    root: import.meta.dirname,
    include: ["src/**/*.test.ts"],
    environment: "happy-dom",
    setupFiles: ["./src/vitestSetup.ts"],
    server: {
      deps: { inline: ["foldkit", "@foldkit/ui", "@alchemy.run/domain"] },
    },
  },
});
