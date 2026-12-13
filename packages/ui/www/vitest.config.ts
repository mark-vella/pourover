import { defineConfig } from "vitest/config";

import { errorEquality } from "@pourover/vitest-config/errorEquality";
import { failEmptyRun } from "@pourover/vitest-config/failEmptyRun";
import { workerShare } from "@pourover/vitest-config/workerShare";

/** Vitest configuration running `@pourover/ui-www` component and field tests in happy-dom. */
export default defineConfig({
  plugins: [errorEquality(), failEmptyRun(), workerShare()],
  test: {
    environment: "happy-dom",
  },
});
