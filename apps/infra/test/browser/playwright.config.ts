import * as Array from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { defineConfig, devices } from "@playwright/test";

import { APP_URL, BUILT_APP_URL, SHOTS_DIR } from "./appUrl.ts";
import type { ShotOptions } from "./fixtures.ts";
import { SHOT } from "./shotName.ts";

// oxlint-disable-next-line pourover-effect-tests/no-manual-effect-runtime-in-tests -- Playwright loads this config outside any Effect runtime; it reads the origin the Vitest host passes, once, at load.
const settings = Effect.runSync(
  Config.all({
    appUrl: Config.URL(APP_URL),
    builtAppUrl: Config.option(Config.URL(BUILT_APP_URL)),
    isCi: Config.Boolean("CI").pipe(Config.withDefault(false)),
    shotsDir: Config.option(Config.String(SHOTS_DIR)),
  }),
);

// `pnpm shots` sets the folder: only the cases tagged `@shot` run, and every screenshot lands there.
const shots = Option.match(settings.shotsDir, {
  onNone: () => ({ grep: /.*/u, shotsDir: undefined }),
  onSome: (folder) => ({ grep: new RegExp(SHOT, "u"), shotsDir: folder }),
});

// The production client build, whose `_headers` file the dev server does not apply. Only `www-app.test.ts` deploys it
// and passes its URL, and it fails when this project ran no test; `pnpm shots` runs without it.
const builtProject = Option.toArray(
  Option.map(settings.builtAppUrl, (url) => ({
    name: "built",
    testMatch: "onboarding.spec.ts",
    use: { ...devices["Desktop Chrome"], baseURL: url.origin },
  })),
);

export default defineConfig<ShotOptions>({
  testDir: ".",
  testMatch: "*.spec.ts",
  outputDir: "test-results",
  fullyParallel: true,
  workers: 4,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  forbidOnly: settings.isCi,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: settings.appUrl.origin,
    trace: "retain-on-failure",
    shotsDir: shots.shotsDir,
  },
  projects: Array.appendAll(
    [
      { name: "warm-up", testMatch: "warmUp.setup.ts", use: { ...devices["Desktop Chrome"] } },
      { name: "chromium", dependencies: ["warm-up"], grep: shots.grep, use: { ...devices["Desktop Chrome"] } },
    ],
    builtProject,
  ),
});
