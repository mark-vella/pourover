import { defineConfig } from "vitest/config";

import { errorEquality } from "@pourover/vitest-config/errorEquality";
import { failEmptyRun } from "@pourover/vitest-config/failEmptyRun";
import { workerShare } from "@pourover/vitest-config/workerShare";

// Vitest skips caching a file that contains `import.meta.glob(` (vitest 5.0.5
// dist/chunks/cli-api.De07GUeT.js:5713-5718), but the type argument on the glob in OnboardingOpenApi.test.ts defeats
// that match, so the cache would keep the test's old expansion after a module is added; this turns the cache off
// instead.
export default defineConfig({
  plugins: [errorEquality(), failEmptyRun(), workerShare()],
  test: { fsModuleCache: false },
});
