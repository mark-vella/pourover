import type { Vite } from "vitest/node";

// `pnpm check` runs 4 Turbo tasks at once (`concurrency` in turbo.json), and Vitest 5.0.5 gives each run as many
// workers as the machine has cores but one (`getDefaultMaxWorkers`, dist/chunks/index.1TqnEahn.js:1622-1625). On 16
// cores that put 33 to 39 workers beside the compiler and the linter, at load 24 to 37, and 8 of 11 runs failed a
// timeout. A quarter of the cores each, resolved by Vitest (`resolveMaxWorkers`, :1626-1633), keeps 4 runs at the
// core count. Vitest applies `--maxWorkers` and `VITEST_MAX_WORKERS` over this (:3729-3734, :9008-9011).
const share = "25%";

export const workerShare = (): Vite.Plugin => ({
  name: "pourover:worker-share",
  config: (config) => (config.test?.maxWorkers === undefined ? { test: { maxWorkers: share } } : {}),
});
