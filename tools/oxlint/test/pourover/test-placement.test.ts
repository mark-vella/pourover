import * as Array from "effect/Array";

import { inTestFolder } from "../../pourover/test-placement.ts";
import { ruleTester } from "../support/rule-tester.ts";

const options = [{ workspaces: ["apps/*", "packages/*", "tools/*"], testsInSrc: ["apps/www-*"] }];

const code = "export {};\n";

const allowed = (filename: string) => ({ name: `allows ${filename}`, filename, code, options });

const misplaced = (filename: string, file: string, folder: string) => ({
  name: `refuses ${filename}`,
  filename,
  code,
  options,
  errors: [{ messageId: "misplaced", data: { file, folder } }],
});

const outside = (filename: string, file: string) => ({
  name: `refuses ${filename}, outside every workspace`,
  filename,
  code,
  options,
  errors: [{ messageId: "outside", data: { file } }],
});

const nested = [{ workspaces: ["apps/*", "packages/*", "packages/ui/*", "tools/*"] }];

ruleTester.run("in-test-folder", inTestFolder, {
  valid: [
    {
      name: "allows a test in a nested workspace's test folder, whichever pattern comes first",
      filename: "packages/ui/www/test/Field.test.ts",
      code,
      options: nested,
    },
    ...Array.map(
      [
        "apps/backend/test/auth/Session.test.ts",
        "apps/infra/test/browser/account.spec.ts",
        "apps/infra/test/local/www-app.test.ts",
        "packages/onboarding/test/Reminders.story.test.ts",
        "tools/oxlint/test/pourover/effect-fn.test.ts",
        "apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts",
        "apps/www-marketing/src/story.test.ts",
        "apps/www-app/src/flags.spec.ts",
        "apps/www-app/src/view.test.tsx",
        "./apps/backend/test/Foo.test.ts",
        String.raw`apps\backend\test\auth\Session.test.ts`,
        String.raw`apps\www-app\src\story.test.ts`,
        "packages/db/test/migration-drift.test.mts",
      ],
      allowed,
    ),
    // Not test files, wherever they are: helpers, fixtures, configs and modules named like a test.
    ...Array.map(
      [
        "apps/backend/src/auth/Session.ts",
        "apps/backend/test/support/withLogLines.ts",
        "apps/www-app/src/testing/hostedOnboarding.ts",
        "apps/www-app/src/vitestSetup.ts",
        "apps/backend/vitest.config.ts",
        "apps/backend/src/testing.ts",
        "apps/backend/src/contest.ts",
        "apps/backend/src/Foo.test.json.ts",
        "vitest.config.ts",
      ],
      allowed,
    ),
    { name: "does nothing without options", filename: "apps/backend/src/Foo.test.ts", code },
    {
      name: "does not judge a file outside the directory oxlint runs in",
      cwd: "/work/pourover",
      filename: "/elsewhere/apps/backend/src/Foo.test.ts",
      code,
      options,
    },
  ],
  invalid: [
    misplaced("packages/auth/src/Foo.test.ts", "packages/auth/src/Foo.test.ts", "packages/auth/test"),
    misplaced("apps/backend/src/auth/Session.test.ts", "apps/backend/src/auth/Session.test.ts", "apps/backend/test"),
    misplaced("apps/backend/Foo.test.ts", "apps/backend/Foo.test.ts", "apps/backend/test"),
    misplaced("apps/backend/tests/Foo.test.ts", "apps/backend/tests/Foo.test.ts", "apps/backend/test"),
    misplaced("apps/backend/scripts/Foo.test.ts", "apps/backend/scripts/Foo.test.ts", "apps/backend/test"),
    misplaced("apps/backend/src/test/Foo.test.ts", "apps/backend/src/test/Foo.test.ts", "apps/backend/test"),
    misplaced("tools/oxlint/src/foo.test.ts", "tools/oxlint/src/foo.test.ts", "tools/oxlint/test"),
    misplaced("tools/oxlint/pourover/foo.test.ts", "tools/oxlint/pourover/foo.test.ts", "tools/oxlint/test"),
    misplaced("packages/api/src/Health.spec.ts", "packages/api/src/Health.spec.ts", "packages/api/test"),
    misplaced("packages/api/src/view.test.tsx", "packages/api/src/view.test.tsx", "packages/api/test"),
    misplaced("packages/api/src/view.spec.jsx", "packages/api/src/view.spec.jsx", "packages/api/test"),
    misplaced("packages/api/src/Health.test.cts", "packages/api/src/Health.test.cts", "packages/api/test"),
    misplaced("packages/api/src/Health.test.mjs", "packages/api/src/Health.test.mjs", "packages/api/test"),
    misplaced("apps/www-app/test/Foo.test.ts", "apps/www-app/test/Foo.test.ts", "apps/www-app/src"),
    misplaced("apps/www-app/Foo.test.ts", "apps/www-app/Foo.test.ts", "apps/www-app/src"),
    misplaced("apps/www-marketing/test/home.test.ts", "apps/www-marketing/test/home.test.ts", "apps/www-marketing/src"),
    misplaced("./packages/auth/src/Foo.test.ts", "packages/auth/src/Foo.test.ts", "packages/auth/test"),
    misplaced(String.raw`packages\auth\src\Foo.test.ts`, "packages/auth/src/Foo.test.ts", "packages/auth/test"),
    misplaced(String.raw`apps\www-app\test\Foo.test.ts`, "apps/www-app/test/Foo.test.ts", "apps/www-app/src"),
    // A folder named `test` inside src or deeper is not the workspace's own test folder.
    misplaced("apps/infra/src/test/Foo.test.ts", "apps/infra/src/test/Foo.test.ts", "apps/infra/test"),
    {
      name: "refuses a test under a nested workspace's src",
      filename: "packages/ui/www/src/Field.test.ts",
      code,
      options: nested,
      errors: [
        { messageId: "misplaced", data: { file: "packages/ui/www/src/Field.test.ts", folder: "packages/ui/www/test" } },
      ],
    },
    outside("Foo.test.ts", "Foo.test.ts"),
    outside("test/Foo.test.ts", "test/Foo.test.ts"),
    outside("docs/guides/example.test.ts", "docs/guides/example.test.ts"),
    outside("apps/Foo.test.ts", "apps/Foo.test.ts"),
    outside("repo-tools/oxlint/test/Foo.test.ts", "repo-tools/oxlint/test/Foo.test.ts"),
    {
      name: "refuses a test whose path from an explicit cwd is misplaced",
      cwd: "/work/pourover",
      filename: "/work/pourover/packages/auth/src/Foo.test.ts",
      code,
      options,
      errors: [
        { messageId: "misplaced", data: { file: "packages/auth/src/Foo.test.ts", folder: "packages/auth/test" } },
      ],
    },
    {
      name: "reports once per file, on the program",
      filename: "packages/auth/src/Foo.test.ts",
      code: "export const a = 1;\nexport const b = 2;\n",
      options,
      errors: [{ messageId: "misplaced", line: 1 }],
    },
  ],
});
