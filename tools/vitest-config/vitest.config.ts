import { defineConfig } from "vitest/config";

import { errorEquality } from "./src/errorEquality.ts";
import { failEmptyRun } from "./src/failEmptyRun.ts";
import { workerShare } from "./src/workerShare.ts";

export default defineConfig({ plugins: [errorEquality(), failEmptyRun(), workerShare()] });
