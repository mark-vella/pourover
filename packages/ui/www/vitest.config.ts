import { defineConfig } from "vitest/config";

import { errorEquality } from "@pourover/vitest-config/errorEquality";
import { failEmptyRun } from "@pourover/vitest-config/failEmptyRun";
import { workerShare } from "@pourover/vitest-config/workerShare";

export default defineConfig({
  plugins: [errorEquality(), failEmptyRun(), workerShare()],
  test: {
    environment: "happy-dom",
    server: {
      deps: { inline: ["foldkit"] },
    },
  },
});
