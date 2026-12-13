import { defineConfig } from "vitest/config";

import { errorEquality } from "@pourover/vitest-config/errorEquality";
import { failEmptyRun } from "@pourover/vitest-config/failEmptyRun";
import { workerShare } from "@pourover/vitest-config/workerShare";

/** Vitest configuration running the backoffice web app's `src/` tests in happy-dom. */
export default defineConfig({
  plugins: [errorEquality(), failEmptyRun(), workerShare()],
  test: {
    root: import.meta.dirname,
    include: ["src/**/*.test.ts"],
    environment: "happy-dom",
  },
});
