import { defineConfig } from "vitest/config";

import { errorEquality } from "@pourover/vitest-config/errorEquality";
import { failEmptyRun } from "@pourover/vitest-config/failEmptyRun";
import { workerShare } from "@pourover/vitest-config/workerShare";

// Runs only the backoffice capture harness, which is not a test (docs/guides/authentication.md, section 12, "Test it").
// @public -- `pnpm --filter @pourover/infra run backoffice:capture` loads it with --config.
export default defineConfig({
  plugins: [errorEquality(), failEmptyRun(), workerShare()],
  test: {
    root: `${import.meta.dirname}/..`,
    include: ["scripts/backofficeCapture.ts"],
  },
});
