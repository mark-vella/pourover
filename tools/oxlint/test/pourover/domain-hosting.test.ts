import { noHostOptions, singleHost } from "../../pourover/domain-hosting.ts";
import { ruleTester } from "../support/rule-tester.ts";

const model = { model: "Onboarding", module: "Onboarding.model" };

const HOST = "apps/backend/src/onboarding/composeOnboarding.ts";

const hostOptions = [{ ...model, host: HOST }];

const fromPackage = 'import { Onboarding, onboardingHandlers } from "@pourover/onboarding/Onboarding.model";\n';

const fromSource = 'import { Onboarding } from "../src/Onboarding.model.ts";\n';

ruleTester.run("no-host-options", noHostOptions, {
  valid: [
    { filename: HOST, code: `${fromPackage}Onboarding.layer(handlers);`, options: [model] },
    {
      filename: "test/Reminders.test.ts",
      code: `${fromSource}Onboarding.layer(handlers).pipe(provide);`,
      options: [model],
    },
    {
      filename: "src/other.ts",
      code: 'import { Onboarding } from "./Other.model.ts";\nOnboarding.layer(handlers, { lazy: ["X"] });',
      options: [model],
    },
    { filename: "src/other.ts", code: "Onboarding.layer(handlers, { lazy: [] });", options: [model] },
    { filename: HOST, code: `${fromPackage}Onboarding.definitions.views.slice(0, 1);`, options: [model] },
  ],
  invalid: [
    {
      filename: HOST,
      code: `${fromPackage}Onboarding.layer(handlers, { lazy: ["ClientProgress"] });`,
      options: [model],
      errors: [{ messageId: "noHostOptions" }],
    },
    {
      filename: "test/Reminders.test.ts",
      code: `${fromSource}Onboarding.layer(handlers, {});`,
      options: [model],
      errors: [{ messageId: "noHostOptions" }],
    },
    {
      filename: HOST,
      code: `${fromPackage}Onboarding.layer(...args);`,
      options: [model],
      errors: [{ messageId: "noHostOptions" }],
    },
    {
      filename: HOST,
      code: 'import { Onboarding as Model } from "@pourover/onboarding/Onboarding.model";\nModel.layer(h, options);',
      options: [model],
      errors: [{ messageId: "noHostOptions" }],
    },
    {
      filename: HOST,
      code: 'import * as M from "@pourover/onboarding/Onboarding.model";\nM.Onboarding.layer(h, { lazy: [] });',
      options: [model],
      errors: [{ messageId: "noHostOptions" }],
    },
    {
      filename: HOST,
      code: `${fromPackage}(Onboarding as typeof Onboarding).layer(h, { lazy: [] });`,
      options: [model],
      errors: [{ messageId: "noHostOptions" }],
    },
  ],
});

ruleTester.run("single-host", singleHost, {
  valid: [
    { filename: HOST, code: `${fromPackage}Onboarding.layer(handlers);`, options: hostOptions },
    {
      filename: `/home/someone/pourover/${HOST}`,
      code: `${fromPackage}Onboarding.layer(handlers);`,
      options: hostOptions,
    },
    {
      filename: "apps/backend/src/onboarding/worker.ts",
      code: `${fromPackage}composeOnboarding(lookup, status);`,
      options: hostOptions,
    },
    {
      filename: "apps/backend/src/onboarding/worker.ts",
      code: 'import { Onboarding } from "./Onboarding.ts";\nOnboarding.layer(handlers);',
      options: hostOptions,
    },
  ],
  invalid: [
    {
      filename: "apps/backend/src/onboarding/worker.ts",
      code: `${fromPackage}Onboarding.layer(handlers);`,
      options: hostOptions,
      errors: [{ messageId: "singleHost" }],
    },
    {
      filename: "apps/infra/test/local/fixture/worker.ts",
      code: 'import * as M from "@pourover/onboarding/Onboarding.model";\nM.Onboarding.layer(handlers);',
      options: hostOptions,
      errors: [{ messageId: "singleHost" }],
    },
    {
      filename: "apps/backend/src/maintenance/composeOnboarding.ts",
      code: `${fromPackage}Onboarding.layer(handlers);`,
      options: hostOptions,
      errors: [{ messageId: "singleHost" }],
    },
  ],
});
