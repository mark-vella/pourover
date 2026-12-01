import { defineConfig } from "vitest/config";

import { errorEquality } from "@pourover/vitest-config/errorEquality";
import { failEmptyRun } from "@pourover/vitest-config/failEmptyRun";
import { longestFirst } from "@pourover/vitest-config/longestFirst";
import { workerShare } from "@pourover/vitest-config/workerShare";

// test:local's slowest files by their test spans, slowest first, as the local gate's receipt of 2026-11-22 timed them
// at a width of two: 205, 65, 39, 36, 36 and 29 s. A span leaves out the file's import and its beforeAll, where
// most local files deploy their stack. longestFirst starts them first only when Vitest's results cache misses a file;
// without a cache Vitest orders by file size, which starts redelivery 7th and queue-faults 10th of 21.
// The names match no file of another script, so its order is Vitest's own. test/node/local-file-order.test.ts fails
// when a name no longer names a file.
export const slowestLocalFiles = [
  "test/local/redelivery.test.ts",
  "test/local/queue-faults.test.ts",
  "test/local/account-deletion.test.ts",
  "test/local/case-erasure-ledger.test.ts",
  "test/local/client-maintenance-cli.test.ts",
  "test/local/client-maintenance.test.ts",
];

// The setup refuses the network to the files `pnpm check` runs, and does nothing for the other scripts' files.
export default defineConfig({
  plugins: [errorEquality(), failEmptyRun(), workerShare()],
  test: {
    setupFiles: ["./test/support/vitestSetup.ts"],
    sequence: { sequencer: longestFirst(slowestLocalFiles) },
  },
});
