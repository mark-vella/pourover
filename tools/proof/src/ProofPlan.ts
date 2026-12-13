import * as Array from "effect/Array";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

// The shape is executor's test plan (executor:e2e/test-plan.ts:1-27, MIT): every promise has, for every level, a cell
// that is scheduled, not applicable with a reason, or not run with a reason. "Missing evidence never implies N/A."
// Pourover runs a different test at each level, so a scheduled cell names its tests, where executor's scenario names
// one test for all its targets. A not-run cell may name the tests that would prove it, so a rename still fails.

// One level for each suite the repository runs, cheapest first, and the test files each suite runs.
export const Level = Schema.Literals(["check", "postgres", "grants", "local", "browser", "deployed"]);

export type Level = typeof Level.Type;

export const levels = Level.literals;

const isTestFile = (file: string) => String.endsWith(".test.ts")(file) || String.endsWith(".test.tsx")(file);

// The browser folder's two files that start no stack: the screenshot-case parse and the stage lock.
const infraCheckFolders = [
  "apps/infra/test/stack/",
  "apps/infra/test/build/",
  "apps/infra/test/node/",
  "apps/infra/test/browser/shot-cases.test.ts",
  "apps/infra/test/browser/StageLock.test.ts",
];

const isDirectChild = (directory: string) => (file: string) =>
  String.startsWith(directory)(file) && !String.includes("/")(String.slice(directory.length)(file));

export const suites = {
  // apps/infra's test script runs these three folders and two files; apps/infra/test/node/test-scripts.test.ts fails when
  // they differ.
  check: {
    suite: "pnpm check (every workspace's test script)",
    runs: (file) =>
      isTestFile(file) &&
      !String.endsWith(".postgres.test.ts")(file) &&
      // tools/proof's Docker cases need a daemon, so its test script leaves them out (tools/proof/package.json).
      !String.endsWith(".docker.test.ts")(file) &&
      (!String.startsWith("apps/infra/")(file) ||
        Array.some(infraCheckFolders, (folder) => String.startsWith(folder)(file))),
  },
  postgres: {
    suite: "pnpm --filter @pourover/backend test:postgres",
    runs: (file) => String.startsWith("apps/backend/test/")(file) && String.endsWith(".postgres.test.ts")(file),
  },
  grants: {
    suite: "pnpm --filter @pourover/infra test:grants-local",
    runs: (file) => String.startsWith("apps/infra/test/grants-local/")(file) && isTestFile(file),
  },
  local: {
    suite: "pnpm --filter @pourover/infra test:local",
    runs: (file) => String.startsWith("apps/infra/test/local/")(file) && isTestFile(file),
  },
  // test:browser runs apps/infra/test/browser/www-app.test.ts, which runs these Playwright files in Chromium.
  browser: {
    suite: "pnpm --filter @pourover/infra test:browser",
    runs: (file) => isDirectChild("apps/infra/test/browser/")(file) && String.endsWith(".spec.ts")(file),
  },
  deployed: {
    suite: "pnpm --filter @pourover/infra test:deployed",
    runs: (file) => isDirectChild("apps/infra/test/")(file) && isTestFile(file),
  },
} satisfies { readonly [level in Level]: { readonly suite: string; readonly runs: (file: string) => boolean } };

// A test is cited by its title. A file whose titles are built at run time, such as `for` over cases with a
// template title, is cited whole, with the reason its titles cannot be read from the source. A test cited beside the
// proof, because its covered file needs a cell, says what it adds instead of proving the promise.
export type TestRef = (
  | { readonly file: string; readonly title: string }
  | { readonly file: string; readonly builtAtRunTime: string }
) & { readonly adds?: string };

// A scheduled cell whose tests prove only part of its promise names that part.
export type Cell =
  | {
      readonly status: "scheduled";
      readonly tests: Array.NonEmptyReadonlyArray<TestRef>;
      readonly part?: string;
    }
  | { readonly status: "not-applicable"; readonly reason: string }
  | { readonly status: "not-run"; readonly reason: string; readonly tests: ReadonlyArray<TestRef> };

export type ProofPromise = {
  readonly area: string;
  readonly title: string;
  readonly cells: { readonly [level in Level]: Cell };
};

// An area owns test files: a path ending in "/" names a directory, any other path one file. Every test file of the
// repository belongs to exactly one area, because the repository's root, apps/, packages/ and tools/ each hold test
// files of more than one area, so a new test file anywhere fails the check until an area names it. A covered area has
// every promise it makes in the plan, so every test file it owns needs a cell. An uncovered area is named so each test
// file has its place.
export type Area = { readonly title: string; readonly covered: boolean; readonly paths: ReadonlyArray<string> };

export const scheduled = (...tests: Array.NonEmptyReadonlyArray<TestRef>): Cell => ({ status: "scheduled", tests });

export const scheduledPart = (part: string, ...tests: Array.NonEmptyReadonlyArray<TestRef>): Cell => ({
  status: "scheduled",
  part,
  tests,
});

export const notApplicable = (reason: string): Cell => ({ status: "not-applicable", reason });

export const notRun = (reason: string, ...tests: ReadonlyArray<TestRef>): Cell => ({
  status: "not-run",
  reason,
  tests,
});

export const builtAtRunTime = (file: string, reason: string): TestRef => ({ file, builtAtRunTime: reason });

export const besides = (adds: string, test: TestRef): TestRef => ({ ...test, adds });

const testsIn =
  (file: string) =>
  (title: string): TestRef => ({ file, title });

export const areas = {
  onboarding: {
    title: "Client onboarding",
    covered: true,
    paths: [
      "packages/onboarding/test/",
      "apps/backend/test/onboarding/",
      "apps/backend/test/scenarios/",
      "apps/backend/test/support/InProcessCloudflare.test.ts",
      "apps/backend/test/support/in-process-cloudflare-fakes.test.ts",
      "apps/backend/test/support/fakeDurableObjectState.test.ts",
      "apps/backend/test/api/OnboardingRoutes.test.ts",
      "apps/www-app/src/blocks/loggedIn/blocks/onboarding/",
      "apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts",
      "apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts",
      "apps/www-app/src/pages/onboarding/OnboardingPage.play.test.ts",
      "apps/www-app/src/pages/onboarding/command.test.ts",
      "apps/www-app/src/pages/onboarding/watchClientProgress.test.ts",
      "apps/www-app/src/blocks/loggedIn/blocks/account/",
      "apps/www-app/src/pages/account/AccountPage.scene.test.ts",
      "apps/www-app/src/pages/account/command.test.ts",
      "apps/www-app/src/pages/account/model.test.ts",
      "apps/www-app/src/service/Onboarding.test.ts",
      "apps/www-app/src/progress-watch.test.ts",
      "apps/www-app/src/init.test.ts",
      "apps/www-app/src/route.test.ts",
      "apps/www-app/src/scene.test.ts",
      "apps/www-app/src/story.test.ts",
      "tools/client-maintenance/test/",
      "apps/infra/test/local/account-deletion.test.ts",
      "apps/infra/test/local/account-resolution.test.ts",
      "apps/infra/test/local/case-erasure-ledger.test.ts",
      "apps/infra/test/local/churn-expiry.test.ts",
      "apps/infra/test/local/client-maintenance-cli.test.ts",
      "apps/infra/test/local/client-maintenance.test.ts",
      "apps/infra/test/node/composeAuth.test.ts",
      "apps/infra/test/local/onboarding-entry.test.ts",
      "apps/infra/test/local/queue-faults.test.ts",
      "apps/infra/test/local/redelivery.test.ts",
      "apps/infra/test/local/www-app.test.ts",
      "apps/infra/test/browser/accessibility.spec.ts",
      "apps/infra/test/browser/account.spec.ts",
      "apps/infra/test/browser/navigation.spec.ts",
      "apps/infra/test/browser/onboarding.spec.ts",
      "apps/infra/test/onboarding.test.ts",
      "apps/infra/test/account-case-retention.test.ts",
      "apps/infra/test/client-maintenance.test.ts",
    ],
  },
  authentication: {
    title:
      "Authentication: sign-up, sessions, password change and reset, /api/me, the gateway's auth rate limit, the auth Worker's RPCs and its retention sweep. The local workerd reset case lives in the backoffice area's apps/infra/test/local/backoffice-gateway.test.ts, whose stack it shares",
    covered: false,
    paths: [
      "packages/auth/test/",
      "apps/backend/test/auth/",
      "apps/backend/test/api/Authentication.test.ts",
      "apps/backend/test/api/AuthRoutes.test.ts",
      "apps/backend/test/api/AuthRateLimit.test.ts",
      "apps/www-app/src/blocks/loggedOut/blocks/login/",
      "apps/www-app/src/pages/login/",
      "apps/www-app/src/routes.test.ts",
      "apps/www-app/src/service/AuthSession.test.ts",
      "apps/www-app/src/flags.test.ts",
      "apps/infra/test/auth.test.ts",
      "apps/infra/test/local/auth-rate-limit.test.ts",
      "apps/infra/test/browser/password.spec.ts",
    ],
  },
  grants: {
    title: "Postgres roles, grants and the restricted Hyperdrive login",
    covered: false,
    paths: [
      "apps/infra/test/grants-local/",
      "apps/infra/test/auth-runtime-grants.test.ts",
      "apps/infra/test/auth-hyperdrive-rotation.test.ts",
      "apps/infra/test/auth-restricted-serving.test.ts",
      "apps/infra/test/node/auth-grants-probe/",
      "apps/infra/test/node/auth-hyperdrive-rotation/",
      "apps/infra/test/node/auth-restricted-serving/",
      "apps/infra/test/node/auth-runtime-grants/",
    ],
  },
  backoffice: {
    title: "Backoffice behind Cloudflare Access, and employee accounts",
    covered: false,
    paths: [
      "apps/backend/test/access/",
      "apps/backend/test/backoffice/",
      "apps/www-backoffice/src/",
      "apps/infra/test/node/backoffice/",
      "apps/infra/test/local/backoffice-gateway.test.ts",
      "apps/infra/test/local/backoffice-invalid-url.test.ts",
      "apps/infra/test/node/backoffice-setup.test.ts",
      "apps/infra/test/local/backoffice.test.ts",
      "apps/infra/test/local/backoffice-unconfigured.test.ts",
      "apps/infra/test/local/backoffice-website.test.ts",
      "apps/infra/test/local/backoffice-website-unconfigured.test.ts",
    ],
  },
  domainHost: {
    title: "The patched Domain host's erasure, unlisting and restore primitives, on a fixture model",
    covered: false,
    paths: ["apps/infra/test/local/domain-erasure.test.ts"],
  },
  placement: {
    title: "EU placement of Domain's objects",
    covered: false,
    paths: [
      "apps/infra/test/domain-placement.test.ts",
      "apps/infra/test/local/domain-jurisdiction.test.ts",
      "apps/infra/test/node/domain-placement-baseline.test.ts",
      "apps/infra/test/node/domain-placement-control.test.ts",
      "apps/infra/test/node/domain-placement-evidence.test.ts",
      "apps/infra/test/node/domain-placement-inventory.test.ts",
      "apps/infra/test/node/domain-placement-lifecycle.test.ts",
      "apps/infra/test/node/domain-placement-recovery.test.ts",
      "apps/infra/test/local/domain-placement-smoke.test.ts",
    ],
  },
  tooling: {
    title:
      "Mail, database migrations, RPC transport, the web apps' shared form fields and controls, repository tooling, and the test suites' own runners and helpers",
    covered: false,
    paths: [
      "apps/backend/test/mail/",
      "apps/backend/test/rpc/",
      "apps/backend/test/RedactedQueryNames.test.ts",
      "packages/db/test/",
      "packages/ui/www/test/",
      "tools/citations/test/",
      "tools/oxlint/anti-slop/",
      "tools/oxlint/test/",
      "tools/pr-media/test/",
      "tools/proof/test/",
      "tools/openapi/test/",
      "tools/suppressions/test/",
      "tools/vendored-repos/test/",
      "tools/vitest-config/test/",
      "apps/www-app/src/golden.test.ts",
      "apps/www-app/src/testing/normalizeHtml.test.ts",
      "apps/www-app/src/testing/goldenPage.test.ts",
      "apps/www-app/src/pages/account/AccountPage.golden.test.ts",
      "apps/www-app/src/pages/onboarding/OnboardingPage.golden.test.ts",
      "apps/infra/test/browser/www-app.test.ts",
      "apps/infra/test/browser/shot-cases.test.ts",
      "apps/infra/test/browser/StageLock.test.ts",
      "apps/infra/test/node/www-app/",
      "apps/infra/test/node/fixtureDatabases.test.ts",
      "apps/infra/test/node/Scenario.test.ts",
      "apps/infra/test/node/ClientMaintenanceDrill.test.ts",
      "apps/infra/test/node/retention-drill-classes.test.ts",
      "apps/infra/test/node/test-scripts.test.ts",
      "apps/infra/test/node/network-refused.test.ts",
      "apps/infra/test/node/local-file-order.test.ts",
    ],
  },
  scenarios: {
    title:
      "The shared scenarios' full mode on local workerd, run by hand or on a tag push, and the in-process check of its driver",
    covered: false,
    paths: ["apps/infra/test/scenarios/", "apps/infra/test/node/scenario-drivers.test.ts"],
  },
  deployment: {
    title:
      "What the stack deploys: the resources, bindings and deploy order of the stage stack, the secret bindings each Worker holds, what the build ships for each Worker and Website, and the web apps' security headers",
    covered: false,
    paths: [
      "apps/infra/test/stack/",
      "apps/infra/test/build/",
      "apps/infra/test/local/security-headers.test.ts",
      "apps/infra/test/node/stack-identity.test.ts",
    ],
  },
  teardown: {
    title:
      "Teardown: the census of what a stage leaves on the account, the generated names it reads back, the stage and prod teardowns, and prod's protection from a plain destroy",
    covered: false,
    paths: [
      "tools/teardown/test/",
      "apps/infra/test/node/owned-names-github.test.ts",
      "apps/infra/test/node/owned-names.test.ts",
      "apps/infra/test/node/prod-protection.test.ts",
    ],
  },
} satisfies { readonly [area: string]: Area };

// Every deployed cell is not run: no deployed suite has run on a commit that holds pull request #105, and no cloud
// run before it wrote a run record. The last cloud runs were at 6cf4f3d562 and before, on suites #105 then changed.
// Contract: replace a cell's reason once `pnpm proof run deployed` records it.
export const notDeployedSince =
  "No deployed suite has run since pull request #105 (cab8c2d80d, 2026-11-15), which changed every deployed suite; the last cloud runs were at 6cf4f3d562 and before, and wrote no run record.";

const noDeployedCase = "No deployed suite covers it.";

// Every onboarding command passes the Session middleware, whose actor the auth Worker reads from Postgres. That read
// is a precondition, which ownWorkflowOnly's postgres cell names; a promise decided inside the Durable Objects has
// nothing else at these two levels.
const noOnboardingPostgres =
  "Decided in Durable Object storage, which holds every onboarding record; Postgres supplies only the signed-in actor, a precondition that ownWorkflowOnly's postgres cell names.";

const noOnboardingRole =
  "The Onboarding Worker holds no Postgres role; the auth Worker's role reads only the signed-in actor here, a precondition that ownWorkflowOnly's grants cell names.";

const noBrowserCase = "No browser case covers it.";

const refusedBeforeSession = "Refused before any handler or Session runs, so no Postgres read or role takes part.";

// test:grants-local deploys the auth runtime role and runs plain SQL as its login; it runs no Worker. So it cannot run
// an auth Worker operation an onboarding promise needs, and proves only the privilege that operation needs: a
// precondition, named in the reason and not as proof.
const grantsOnlyPrivilege = (operation: string) =>
  `test:grants-local runs plain SQL as the auth runtime role's login and no Worker, so it cannot run ${operation}. It proves only that the role may insert, update, read and delete rows of user, session, account and verification, which that needs: apps/infra/test/grants-local/auth-runtime-grants.test.ts "initial deploy grants exact CRUD on all four auth tables, then an unchanged deploy changes nothing".`;

const storyOnboarding = testsIn("packages/onboarding/test/ClientOnboarding.story.test.ts");

const modelLaws = testsIn("packages/onboarding/test/ClientOnboarding.model.test.ts");

const modelReaders = testsIn("packages/onboarding/test/Onboarding.model.test.ts");

const middlewareWire = testsIn("packages/onboarding/test/middleware-wire.test.ts");

const apiDescriptions = testsIn("packages/onboarding/test/descriptions.test.ts");

const modelApi = testsIn("packages/onboarding/test/ClientOnboardingApi.test.ts");

const clientCommandId = testsIn("packages/onboarding/test/ClientCommandId.test.ts");

const clientProgress = testsIn("packages/onboarding/test/ClientProgress.test.ts");

const accountWrite = testsIn("packages/onboarding/test/AccountWrite.test.ts");

const remindersStory = testsIn("packages/onboarding/test/Reminders.story.test.ts");

const reminders = testsIn("packages/onboarding/test/Reminders.test.ts");

const reminderDelivery = testsIn("packages/onboarding/test/ReminderDelivery.story.test.ts");

const reminderOffsets = testsIn("packages/onboarding/test/ReminderOffsets.test.ts");

const stopReminders = testsIn("packages/onboarding/test/StopReminders.story.test.ts");

const expireWorkflow = testsIn("packages/onboarding/test/ExpireWorkflow.story.test.ts");

const caseRetentionStory = testsIn("packages/onboarding/test/AccountCaseRetention.story.test.ts");

const caseRetention = testsIn("packages/onboarding/test/AccountCaseRetention.test.ts");

const caseAlerts = testsIn("packages/onboarding/test/AccountCaseAlerts.test.ts");

const caseErasureStory = testsIn("packages/onboarding/test/CaseErasure.story.test.ts");

const caseErasure = testsIn("packages/onboarding/test/CaseErasure.test.ts");

const progress = testsIn("packages/onboarding/test/Progress.test.ts");

const deleteAccount = testsIn("packages/onboarding/test/DeleteAccount.story.test.ts");

const deleteRestored = testsIn("packages/onboarding/test/DeleteRestoredAccount.story.test.ts");

const expireRestoredCase = testsIn("packages/onboarding/test/ExpireRestoredCase.story.test.ts");

const expireRestoredWorkflow = testsIn("packages/onboarding/test/ExpireRestoredWorkflow.story.test.ts");

const resolveResolution = testsIn("packages/onboarding/test/ResolveAccountResolution.test.ts");

const maintenanceApi = testsIn("packages/onboarding/test/ClientMaintenanceApi.test.ts");

const maintenanceInspection = testsIn("packages/onboarding/test/ClientMaintenanceInspection.test.ts");

const maintenanceRequestId = testsIn("packages/onboarding/test/MaintenanceRequestId.test.ts");

const missingAuthority = testsIn("packages/onboarding/test/missing-authority.test.ts");

const mixedVersion = testsIn("packages/onboarding/test/mixed-version.test.ts");

const profileInput = testsIn("packages/onboarding/test/ProfileInput.test.ts");

const hostedApi = testsIn("apps/backend/test/onboarding/ClientOnboardingApi.test.ts");

const inProcessCloudflare = testsIn("apps/backend/test/support/InProcessCloudflare.test.ts");

const inProcessCloudflareFakes = testsIn("apps/backend/test/support/in-process-cloudflare-fakes.test.ts");

const fakeDurableObjectState = testsIn("apps/backend/test/support/fakeDurableObjectState.test.ts");

const accountStatus = testsIn("apps/backend/test/onboarding/AccountStatus.test.ts");

const caseStore = testsIn("apps/backend/test/onboarding/CaseStore.test.ts");

const hostLedger = testsIn("apps/backend/test/onboarding/case-erasure-ledger.test.ts");

const hostReadersHold = testsIn("apps/backend/test/onboarding/readers-hold.test.ts");

const hostResolutionFaults = testsIn("apps/backend/test/onboarding/account-resolution-faults.test.ts");

const telemetry = testsIn("apps/backend/test/onboarding/OnboardingTelemetry.test.ts");

const reminderMail = testsIn("apps/backend/test/onboarding/ReminderMail.test.ts");

const reminderRecorder = testsIn("apps/backend/test/onboarding/ReminderRecorder.test.ts");

const requestBounds = testsIn("apps/backend/test/onboarding/RequestBounds.test.ts");

const ledger = testsIn("apps/backend/test/onboarding/ledger/CaseErasureLedger.test.ts");

const ledgerEntries = testsIn("apps/backend/test/onboarding/ledger/ledgerEntries.test.ts");

const authUserDirectory = testsIn("apps/backend/test/onboarding/maintenance/AuthUserDirectory.test.ts");

const receiver = testsIn("apps/backend/test/onboarding/maintenance/clientMaintenanceReceiver.test.ts");

const ingressWorker = testsIn("apps/backend/test/onboarding/maintenance/worker.test.ts");

const onboardingRoutes = testsIn("apps/backend/test/api/OnboardingRoutes.test.ts");

const authSessionPostgres = testsIn("apps/backend/test/auth/Session.postgres.test.ts");

const authSession = testsIn("apps/backend/test/auth/Session.test.ts");

const appScene = testsIn("apps/www-app/src/scene.test.ts");

const appStory = testsIn("apps/www-app/src/story.test.ts");

const appInit = testsIn("apps/www-app/src/init.test.ts");

const appRoute = testsIn("apps/www-app/src/route.test.ts");

const pageStory = testsIn("apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts");

const pageScene = testsIn("apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts");

const pageCommand = testsIn("apps/www-app/src/blocks/loggedIn/blocks/onboarding/command.test.ts");

const pageSubscription = testsIn("apps/www-app/src/blocks/loggedIn/blocks/onboarding/subscription.test.ts");

const onboardingPageStory = testsIn("apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts");

const onboardingPageScene = testsIn("apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts");

const onboardingPageCommand = testsIn("apps/www-app/src/pages/onboarding/command.test.ts");

const onboardingPageWatch = testsIn("apps/www-app/src/pages/onboarding/watchClientProgress.test.ts");

const onboardingPagePlay = testsIn("apps/www-app/src/pages/onboarding/OnboardingPage.play.test.ts");

const accountScene = testsIn("apps/www-app/src/blocks/loggedIn/blocks/account/scene.test.ts");

const accountCommand = testsIn("apps/www-app/src/blocks/loggedIn/blocks/account/command.test.ts");

const accountModel = testsIn("apps/www-app/src/blocks/loggedIn/blocks/account/model.test.ts");

const accountPageScene = testsIn("apps/www-app/src/pages/account/AccountPage.scene.test.ts");

const accountPageCommand = testsIn("apps/www-app/src/pages/account/command.test.ts");

const accountPageModel = testsIn("apps/www-app/src/pages/account/model.test.ts");

const onboardingService = testsIn("apps/www-app/src/service/Onboarding.test.ts");

const progressWatch = testsIn("apps/www-app/src/progress-watch.test.ts");

const composeAuth = testsIn("apps/infra/test/node/composeAuth.test.ts");

const maintenanceCli = testsIn("tools/client-maintenance/test/ClientMaintenance.test.ts");

const localAccountDeletion = testsIn("apps/infra/test/local/account-deletion.test.ts");

const localResolution = testsIn("apps/infra/test/local/account-resolution.test.ts");

const localLedger = testsIn("apps/infra/test/local/case-erasure-ledger.test.ts");

const localChurnExpiry = testsIn("apps/infra/test/local/churn-expiry.test.ts");

const localMaintenanceCli = testsIn("apps/infra/test/local/client-maintenance-cli.test.ts");

const localMaintenance = testsIn("apps/infra/test/local/client-maintenance.test.ts");

const localEntry = testsIn("apps/infra/test/local/onboarding-entry.test.ts");

const localQueueFaults = testsIn("apps/infra/test/local/queue-faults.test.ts");

const localRedelivery = testsIn("apps/infra/test/local/redelivery.test.ts");

const localWwwApp = testsIn("apps/infra/test/local/www-app.test.ts");

const browserAccessibility = testsIn("apps/infra/test/browser/accessibility.spec.ts");

const browserAccount = testsIn("apps/infra/test/browser/account.spec.ts");

const browserNavigation = testsIn("apps/infra/test/browser/navigation.spec.ts");

const browserOnboarding = testsIn("apps/infra/test/browser/onboarding.spec.ts");

const deployedOnboarding = testsIn("apps/infra/test/onboarding.test.ts");

const deployedRetention = testsIn("apps/infra/test/account-case-retention.test.ts");

const deployedMaintenance = testsIn("apps/infra/test/client-maintenance.test.ts");

const deployedAuth = testsIn("apps/infra/test/auth.test.ts");

const deployedRestricted = testsIn("apps/infra/test/auth-restricted-serving.test.ts");

const deployedRotation = testsIn("apps/infra/test/auth-hyperdrive-rotation.test.ts");

export const promises = {
  stepsInOrder: {
    area: "onboarding",
    title:
      "A client starts onboarding, saves a profile, accepts the terms and submits, in that order; a step out of order is refused with the current progress",
    cells: {
      check: scheduled(
        storyOnboarding("records the start from NotStarted, then a repeated start records nothing"),
        storyOnboarding("refuses terms and submit, ignores completion, and saves the profile"),
        storyOnboarding("refuses submit, ignores completion and an equal profile, saves a new one, and accepts terms"),
        storyOnboarding("refuses profile and terms, and ignores submit and completion"),
        storyOnboarding("records nothing in every state after the start, and replies the progress unchanged"),
        hostedApi("refuses a step out of order with the evidence of the owner's own progress"),
        pageStory("entering the page starts the workflow, and the watch shows its progress"),
        onboardingPageStory("entering the page starts the workflow, and the watch shows its progress"),
        onboardingPagePlay("starts the workflow, saves a profile, and the watch moves the page to the terms"),
        pageScene("walks from the profile form through the terms and submit, and the watch shows the dashboard"),
        onboardingPageScene(
          "walks from the profile form through the terms and submit, and the watch shows the dashboard",
        ),
        appScene("a successful sign-in lands on onboarding, which starts the workflow"),
        appInit("sends a signed-in visitor of / to onboarding and starts the workflow for the actor"),
        onboardingService("returns the reply's progress"),
        onboardingService("keeps a rejection typed, with its fields"),
      ),
      postgres: notApplicable(noOnboardingPostgres),
      grants: notApplicable(noOnboardingRole),
      local: scheduled(
        localWwwApp(
          "the app's Onboarding Service reports a refused step, a foreign workflow and a missing session by tag",
        ),
        localWwwApp(
          "a watch through the app origin follows one workflow from StartOnboarding to Completed, and a resent step adds nothing",
        ),
      ),
      browser: scheduled(
        browserOnboarding("signs in and onboards by keyboard alone, with focus on each new screen's heading"),
      ),
      deployed: notRun(
        notDeployedSince,
        deployedOnboarding(
          "submitting before accepting the terms is refused with StepNotAllowed and the current progress",
        ),
        deployedOnboarding("a second session for the same client resumes the same workflow"),
        deployedOnboarding(
          "a fresh client completes onboarding through the account write, repeats change nothing, and /api/me turns onboarded",
        ),
        deployedRestricted(
          "a password client signs up, verifies, signs in, completes onboarding through the Website and signs out",
        ),
      ),
    },
  },
  ownWorkflowOnly: {
    area: "onboarding",
    title:
      "Only the signed-in client reads or changes their own workflow; another client, a superadmin and a visitor without a session are refused",
    cells: {
      check: scheduled(
        storyOnboarding("refuses another client's commands before any state check and records nothing"),
        storyOnboarding("refuses another client on a workflow that has not started"),
        storyOnboarding("refuses a superadmin on their own user id and records nothing"),
        besides(
          "generated command sequences on Domain.InMemory check, after every step, that a step by another client is refused and records nothing (law 5); dropping ownWorkflow from StopReminders broke it",
          modelLaws("keeps seven laws over generated command sequences"),
        ),
        modelApi("a client reaches only its own commands and reads, and every one of them runs Session"),
        besides(
          "fails when an error one of the three onboarding Apis can answer, Session's Unauthorized included, has no description; removing Unauthorized's broke it",
          apiDescriptions("has a description on each error, but Domain's own ConsistencyTimeout"),
        ),
        clientProgress("lets only the client the key names read it, and no one without a session"),
        hostedApi("starts the owner's workflow once through the Session middleware and refuses everyone else"),
        hostedApi("answers every call without a session with Unauthorized"),
        hostedApi("answers AuthenticationUnavailable when the session lookup fails or the auth Worker is unreachable"),
        hostedApi(
          "refuses another client's and a superadmin's commands and reads, leaving the owner's workflow unchanged",
        ),
        hostedApi("refuses another client's read of the owner's workflow"),
        hostedApi("refuses a superadmin's read of another user's workflow, even one named by the superadmin's own id"),
        pageStory("a forbidden step keeps the page and shows why"),
        onboardingPageStory("a forbidden step keeps the page and shows why"),
        pageStory("a lost session is reported to the parent"),
        onboardingPageStory("a lost session is reported to the parent"),
        appInit("sends a signed-out visitor of /onboarding to the login page"),
        appScene("a signed-out visitor who opens the account address is redirected to the login page"),
      ),
      postgres: notApplicable(
        "test:postgres runs the auth Worker's session read on Postgres and no onboarding model, so no refusal is decided there. It proves only the actor every refusal judges, a precondition: apps/backend/test/auth/Session.postgres.test.ts \"carries when the session was signed in, keeps it across a refresh, starts later on a new sign-in, and drops it when impersonated\" reads a real session's user id and role.",
      ),
      grants: notApplicable(grantsOnlyPrivilege("GetActor or a refusal it informs")),
      local: scheduled(
        localWwwApp(
          "a watch through the gateway and through the app refuses a missing session and a foreign workflow by tag",
        ),
        localLedger("refuses a live events read of a client's progress to another client and to no session"),
        localAccountDeletion(
          "a signed-in client's rejected command and read for another id store that id nowhere, and the id's first accepted command lists it",
        ),
      ),
      browser: notRun("No browser case signs in a second client or a superadmin."),
      deployed: notRun(
        notDeployedSince,
        deployedOnboarding("a client cannot read or change another user's workflow"),
        deployedOnboarding(
          "every onboarding call is Unauthorized without a session, and the Onboarding Worker has no URL",
        ),
        deployedOnboarding(
          "a superadmin is forbidden from client onboarding and cannot set status through the admin API",
        ),
      ),
    },
  },
  clientCommandIds: {
    area: "onboarding",
    title:
      "A client resends a step under its own command id and gets the first reply; an id the client does not own is refused",
    cells: {
      check: scheduled(
        clientCommandId("an id the app mints for a client is one that client owns, and no other actor does"),
        clientCommandId("decodes only an owner, a colon and a lowercase UUID v4"),
        hostedApi(
          "accepts the owner's own commandId, and a resend under it returns the first reply and records nothing",
        ),
        hostedApi("refuses another client's replay of the owner's commandId, so it returns no receipt"),
        hostedApi("refuses a client's send under a scheduled command's id, so the scheduled churn still records"),
        hostedApi("accepts a commandId only as its client owner's userId, a colon and a UUID v4"),
        pageCommand("a new step is sent for the user's own workflow under a fresh id of the user's own"),
        onboardingPageCommand("a new step is sent for the user's own workflow under a fresh id of the user's own"),
        pageCommand("a resent step goes out under the id it was first sent with"),
        onboardingPageCommand("a resent step goes out under the id it was first sent with"),
        onboardingService("dies when Session refuses the command id, which only a bug in the app sends"),
      ),
      postgres: notApplicable(noOnboardingPostgres),
      grants: notApplicable(noOnboardingRole),
      local: scheduled(
        localWwwApp(
          "a watch through the app origin follows one workflow from StartOnboarding to Completed, and a resent step adds nothing",
        ),
      ),
      browser: notRun(
        "No browser case resends a step. account.spec.ts resends a deletion, but the resend is refused or decided again, so it never gets a first reply back.",
      ),
      deployed: notRun(
        notDeployedSince,
        deployedOnboarding(
          "a client's own command id resends its first reply, and another client's replay or a scheduled id is refused",
        ),
      ),
    },
  },
  liveProgress: {
    area: "onboarding",
    title:
      "The page follows the workflow through a live watch of the ClientProgress View, which holds the aggregate's own state, and runs only on the onboarding page",
    cells: {
      check: scheduled(
        clientProgress("follows the aggregate's state through a client's whole workflow, frame by frame"),
        clientProgress("covers every event the aggregate records"),
        clientProgress("holds the aggregate's state after $name"),
        clientProgress("declares no version, so no deploy recomputes a key from a history an erase has shortened"),
        clientProgress("emits no events, so it stores no entry that copies the profile"),
        clientProgress("has no consumer, which would copy its state into another log"),
        pageSubscription("reports each progress of the user's own workflow, then the account's deletion"),
        onboardingPageWatch("reports each progress of the user's own workflow, then the account's deletion"),
        pageSubscription("maps a refused watch to its problem by tag"),
        onboardingPageWatch("maps a refused watch to its problem by tag"),
        pageSubscription("keeps a silent watch open past the 20-second call deadline"),
        onboardingPageWatch("keeps a silent watch open past the 20-second call deadline"),
        pageSubscription("logs a frame the page cannot decode, then shows the watch as unavailable"),
        onboardingPageWatch("logs a frame the page cannot decode, then shows the watch as unavailable"),
        progressWatch("runs only on the onboarding page: it ends when the visitor leaves and starts again on return"),
        progressWatch("a signed-in visitor who lands on a missing page starts no watch until they open onboarding"),
        progressWatch("keeps running while signing out waits for its answer, and ends once the visitor is signed out"),
        progressWatch("a watch refused for a lost session leads to the login page and does not start again"),
        pageStory("a restarted watch shows loading until its first frame, and a stopped page stays stopped"),
        onboardingPageStory("a restarted watch shows loading until its first frame, and a stopped page stays stopped"),
        onboardingPagePlay("returning to the page commits no screen from before it left: loading shows first"),
        pageStory("a watch that ends $name stops the page, and a retry starts it again"),
        onboardingPageStory("a watch that ends $name stops the page, and a retry starts it again"),
        pageScene("a watch that ends $name shows why and a retry, which starts and watches again"),
        onboardingPageScene("a watch that ends $name shows why and a retry, which starts and watches again"),
        appScene("returning to onboarding shows no stale screen before the watch's first frame"),
      ),
      postgres: notApplicable(noOnboardingPostgres),
      grants: notApplicable(noOnboardingRole),
      local: scheduled(
        localWwwApp(
          "a watch through the app origin follows one workflow from StartOnboarding to Completed, and a resent step adds nothing",
        ),
      ),
      browser: scheduled(
        browserNavigation("a reload of a deep link shows the saved step, with focus on its heading"),
        browserNavigation(
          "back leaves the onboarding page and closes its live read; forward returns and opens a new one",
        ),
        browserNavigation("signing out closes the live read and returns home"),
      ),
      deployed: notRun(
        notDeployedSince,
        deployedAuth(
          "through the app origin, a live read follows onboarding to Completed by the real account write, and /api/me turns onboarded",
        ),
      ),
    },
  },
  watchResume: {
    area: "onboarding",
    title:
      "One watch never goes backwards: it skips a snapshot at or below its cursor, and a socket that closes without an Exit reconnects from that cursor with backoff min(5 s, 100 ms × 2^n), failing with RpcClientError after 8 attempts in a row",
    cells: {
      check: notRun(
        "No test closes a watch's socket or offers it an older snapshot, so the cursor skip, the backoff and the eighth failure are never observed; the guides cite only the patched source. The page's handling of the final failure is liveProgress's.",
      ),
      postgres: notApplicable(
        "A watch's socket and cursor live in the browser and the View's object; Postgres holds neither.",
      ),
      grants: notApplicable("A watch reads no Postgres table of its own; its session check is ownWorkflowOnly's."),
      local: notRun("No local-runtime case drops a watch's socket or replays an older snapshot to it."),
      browser: notRun("No browser case drops the socket; navigation.spec.ts closes it only by leaving the page."),
      deployed: notRun(noDeployedCase),
    },
  },
  optimisticSteps: {
    area: "onboarding",
    title:
      "A step shows the screen it leads to at once, and a lost reply keeps the intent and its id, so taking the step again resends it",
    cells: {
      check: scheduled(
        pageStory(
          "a step is predicted at once, stays predicted when its reply beats its frame, and the frame confirms it",
        ),
        onboardingPageStory(
          "a step is predicted at once, stays predicted when its reply beats its frame, and the frame confirms it",
        ),
        pageStory("a frame that differs from the prediction replaces it while the reply is still out"),
        onboardingPageStory("a frame that differs from the prediction replaces it while the reply is still out"),
        pageStory("a lost reply leaves the step unconfirmed, and taking it again resends it under the same id"),
        onboardingPageStory(
          "a lost reply leaves the step unconfirmed, and taking it again resends it under the same id",
        ),
        pageStory("a changed profile after a lost reply is a new intent, so it goes out under a new id"),
        onboardingPageStory("a changed profile after a lost reply is a new intent, so it goes out under a new id"),
        pageStory("a lost reply keeps its id through frames that do not record the step and a restarted watch"),
        onboardingPageStory(
          "a lost reply keeps its id through frames that do not record the step and a restarted watch",
        ),
        pageStory("a recorded step stays settled when a later frame from another device changes the profile"),
        onboardingPageStory("a recorded step stays settled when a later frame from another device changes the profile"),
        pageStory("a rejected prediction rolls back to the watched step and shows why, until the watch shows a change"),
        onboardingPageStory(
          "a rejected prediction rolls back to the watched step and shows why, until the watch shows a change",
        ),
        pageStory("a reply that settles after a newer watched state leaves that state in place"),
        onboardingPageStory("a reply that settles after a newer watched state leaves that state in place"),
        pageScene("an accepted step shows the next screen at once, and the watch fills in what the server recorded"),
        onboardingPageScene(
          "an accepted step shows the next screen at once, and the watch fills in what the server recorded",
        ),
        pageScene("a refused prediction rolls back to the watched step and shows why"),
        onboardingPageScene("a refused prediction rolls back to the watched step and shows why"),
        pageScene("a lost reply shows the watched step with a notice, and taking the step again resends the same id"),
        onboardingPageScene(
          "a lost reply shows the watched step with a notice, and taking the step again resends the same id",
        ),
        pageScene(
          "a saved profile whose frame the watch skipped does not hide the completed workflow another device reached",
        ),
        onboardingPageScene(
          "a saved profile whose frame the watch skipped does not hide the completed workflow another device reached",
        ),
        pageScene("a start that fails after the watch has shown progress keeps the page, and the watch still moves it"),
        onboardingPageScene(
          "a start that fails after the watch has shown progress keeps the page, and the watch still moves it",
        ),
        pageCommand("a failed step reports its intent, its problem by tag and the id it was sent under"),
        onboardingPageCommand("a failed step reports its intent, its problem by tag and the id it was sent under"),
        onboardingService("fails a call with no answer within 20 seconds with OnboardingUnavailable"),
        onboardingService(
          "reports the gateway's empty 503 for an unreachable Onboarding Worker as OnboardingUnavailable",
        ),
      ),
      postgres: notApplicable(noOnboardingPostgres),
      grants: notApplicable(noOnboardingRole),
      local: notRun(
        "No local-runtime case loses a step's reply or predicts a screen; it drives the Services, not the page.",
      ),
      browser: notRun(
        "No browser case loses a step's reply; account.spec.ts loses a deletion's, which accountDeletionByClient cites.",
      ),
      deployed: notRun(noDeployedCase),
    },
  },
  gatewayForward: {
    area: "onboarding",
    title:
      "The gateway hands the onboarding Api's POST and WebSocket upgrade unchanged to the private Onboarding Worker, and answers 426 to a plain GET",
    cells: {
      check: scheduled(
        onboardingRoutes("returns the Onboarding Worker's status, NDJSON body and every Set-Cookie unchanged"),
        onboardingRoutes("returns an Onboarding Worker error status and body unchanged"),
        onboardingRoutes("hands the Onboarding Worker the original request with its URL, method, cookie and body"),
        onboardingRoutes(
          "answers 503 with no detail and logs only the binding and error tag when the binding rejects or is missing",
        ),
        onboardingRoutes(
          "forwards POST /api/onboarding/client and a WebSocket upgrade on GET, answering 426 to a plain GET and 404 elsewhere",
        ),
        onboardingRoutes("forwards the Domain client's POST /api/onboarding/client/ with its trailing slash"),
        hostedApi(
          "serves the Api over HTTP, answering 200 with typed replies and failures, and reads ignore a commandId",
        ),
      ),
      postgres: notApplicable(noOnboardingPostgres),
      grants: notApplicable(noOnboardingRole),
      local: scheduled(
        localWwwApp("a plain GET on the live-read path is answered 426 by the gateway and through the app"),
        localEntry(
          "the real recording Onboarding entry boots and answers a read and a command as RPC through the gateway",
        ),
      ),
      browser: scheduled(
        browserOnboarding("signs in and onboards by keyboard alone, with focus on each new screen's heading"),
        browserNavigation(
          "back leaves the onboarding page and closes its live read; forward returns and opens a new one",
        ),
      ),
      deployed: notRun(
        notDeployedSince,
        deployedOnboarding("a Domain call through the gateway reaches the client's aggregate on the Onboarding Worker"),
        deployedOnboarding(
          "every onboarding call is Unauthorized without a session, and the Onboarding Worker has no URL",
        ),
        deployedAuth(
          "through the app origin, a live read follows onboarding to Completed by the real account write, and /api/me turns onboarded",
        ),
      ),
    },
  },
  oneCommandAtATime: {
    area: "onboarding",
    title:
      "The commands of one workflow run one at a time, because Domain's host decides each inside the Durable Object's blockConcurrencyWhile and Pourover adds no lock of its own",
    cells: {
      check: notApplicable(
        "Domain.InMemory orders a workflow's commands with its own semaphore (@alchemy.run/domain/src/InMemory.ts:399), not the Cloudflare host's blockConcurrencyWhile (@alchemy.run/domain/src/Cloudflare/index.ts:146-150), so a test here would prove the in-memory host's order, not the deployed one's.",
      ),
      postgres: notApplicable("Commands are ordered inside the Durable Object; Postgres runs none of them."),
      grants: notApplicable("Commands are ordered inside the Durable Object; no role takes part."),
      local: notRun(
        "No local-runtime case sends two commands to one workflow at once, though workerd runs the host's blockConcurrencyWhile, so one could prove it.",
      ),
      browser: notRun("No browser case sends two steps of one workflow at once."),
      deployed: notRun(noDeployedCase),
    },
  },
  requestBounds: {
    area: "onboarding",
    title:
      "The Onboarding Worker refuses a command body over 2048 bytes, empty or not NDJSON, and a display name that is empty, untrimmed or over 64 code points, before any handler runs",
    cells: {
      check: scheduled(
        requestBounds("$name"),
        requestBounds("leaves a GET, such as a live read's WebSocket upgrade, to the app"),
        requestBounds(
          "passes the largest SaveProfile the client sends unchanged, with at least half the budget to spare",
        ),
        profileInput("$name: $accepted"),
        hostedApi("saves a 64-character display name and refuses a 65-character one before any handler runs"),
        pageStory("an incomplete profile sends nothing and marks the missing fields"),
        onboardingPageStory("an incomplete profile sends nothing and marks the missing fields"),
        pageStory("a 65-character display name sends nothing and says why"),
        onboardingPageStory("a 65-character display name sends nothing and says why"),
        pageStory("a display name of 64 emoji, counted as characters rather than UTF-16 units, is saved"),
        onboardingPageStory("a display name of 64 emoji, counted as characters rather than UTF-16 units, is saved"),
        pageStory("a display name of only spaces is required, not too long"),
        onboardingPageStory("a display name of only spaces is required, not too long"),
        pageScene("a 65-character display name is described as too long and keeps the form from saving"),
        onboardingPageScene("a 65-character display name is described as too long and keeps the form from saving"),
      ),
      postgres: notApplicable(refusedBeforeSession),
      grants: notApplicable(refusedBeforeSession),
      local: notRun(
        "No local-runtime case sends an oversized or non-NDJSON body to the client onboarding path; client-maintenance.test.ts bounds only the maintenance ingress (ownerResolution).",
      ),
      browser: notRun(noBrowserCase),
      deployed: notRun(noDeployedCase),
    },
  },
  countryCode: {
    area: "onboarding",
    title: "SaveProfile takes a country code only from the 249 assigned ISO 3166-1 alpha-2 codes",
    cells: {
      check: notRun(
        "No test sends an unassigned country code beside a valid name. The invalid profile in apps/backend/test/onboarding/ClientOnboardingApi.test.ts pairs XX with a blank name, so its refusal does not show the code was refused.",
      ),
      postgres: notApplicable(refusedBeforeSession),
      grants: notApplicable(refusedBeforeSession),
      local: notRun("No local-runtime case sends an unassigned country code."),
      browser: notRun("No browser case enters an unassigned country code."),
      deployed: notRun(noDeployedCase),
    },
  },
  accountWrite: {
    area: "onboarding",
    title:
      "After Submit the auth Worker marks the account onboarded, at least once, and the workflow completes without another Submit",
    cells: {
      check: scheduled(
        accountWrite("writes the account again without firing the recheck again, and the next recheck completes it"),
        storyOnboarding(
          "keeps the first terms, ignores completion, saves a new profile, then submit replies finishing and completes",
        ),
        storyOnboarding("refuses profile and terms, and a repeated submit asks for the account update again"),
        storyOnboarding("records a recheck in Finishing, and the policy writes the account again and completes"),
        storyOnboarding("records nothing for a recheck in Completed"),
        storyOnboarding("records nothing for a recheck before the submit"),
        storyOnboarding("refuses terms and submit, ignores completion and a recheck, and saves the profile"),
        hostedApi("takes the owner from a saved profile to completed, through the account write"),
        hostedApi("rechecks a failed account write two minutes after the submit, which completes the workflow"),
        hostedApi("redelivers an account write refused for its configuration, and completes once it is repaired"),
        hostedApi("starts no account write for a staged delivery once its workflow completed"),
        accountStatus("marks the user onboarded through the auth Worker with the account write key, binding it once"),
        accountStatus("reports the auth Worker's failed account update as onboarding's account update failure"),
        accountStatus("reports an unreachable auth Worker as onboarding's account update failure"),
        accountStatus("gives up on an auth Worker that has not answered after 4 seconds, logging the timeout"),
        pageStory(
          "after submit, the watch takes the page from finishing to completed and focuses its heading, sending no step",
        ),
        onboardingPageStory(
          "after submit, the watch takes the page from finishing to completed and focuses its heading, sending no step",
        ),
        pageScene("a finishing frame without an account write, or with a pending one, keeps the waiting screen"),
        onboardingPageScene(
          "a finishing frame without an account write, or with a pending one, keeps the waiting screen",
        ),
        authSession("MarkOnboarded sets the status, and a second call succeeds and keeps it"),
        authSession("writes when the caller presents the account write key"),
        inProcessCloudflare("fast: the kick, the 10 s backstop and the scheduler's 30 s retry complete one Submit"),
        inProcessCloudflare(
          "slow: the kick's write outlives the 10 s backstop, which finds the lease busy and runs again when the 60 s lease expires, without a resubmit",
        ),
        inProcessCloudflare(
          "overlap: the busy backstop moves its drain to the lease's expiry, and after two slow failures the recheck's kick writes the account",
        ),
        besides(
          "fails when Alchemy's workerd wrappers start calling a native state or storage member the in-process host's fake lacks",
          inProcessCloudflareFakes("implement every native state and storage member Alchemy's workerd wrappers call"),
        ),
        besides(
          "fails when Alchemy's Durable Object or Workflow declare path, or Domain's backfill, reads a Worker member the in-process host's fake Worker lacks",
          inProcessCloudflareFakes("give the Worker every member Alchemy's declare paths and Domain's backfill read"),
        ),
        besides(
          "fails when Cloudflare's own bridge passes its objects other options than the in-process host does",
          inProcessCloudflareFakes("build each object with the bridge options Cloudflare's own bridge passes"),
        ),
        besides(
          "fails when Alchemy's stub carries its trace context another way than the in-process host strips it",
          inProcessCloudflareFakes(
            "strip the trace context a stub appends as Alchemy's internal takeRpcTraceContext does",
          ),
        ),
        besides(
          "fails when Alchemy stops selecting its runtime phase through ALCHEMY_PHASE, which the in-process host sets",
          inProcessCloudflareFakes("select Alchemy's runtime phase through ALCHEMY_PHASE"),
        ),
        besides(
          "fails when the in-process host's clock starts where Alchemy's alarm scheduler refuses a Submit's alarm",
          inProcessCloudflare(
            "starts its clock where Alchemy's alarm scheduler accepts it, so a Submit needs no advance first",
          ),
        ),
        besides(
          "fails when a case on the in-process host can end with a virtual sleep still pending, or name none of the waitUntil work the sleep left",
          inProcessCloudflare("fails a case that ends while its account write is still held, naming the work left"),
        ),
        besides(
          "fails when a case on the in-process host can end with a blockConcurrencyWhile section still holding its object",
          inProcessCloudflare(
            "fails a case that ends while a blockConcurrencyWhile section is still held, naming the object",
          ),
        ),
        besides(
          "fails when a storage call the in-process host's fake fails, which no test planted, leaves the case passing because the code swallowed it",
          inProcessCloudflare(
            "fails a case whose delivery swallows a storage call the fake fails, which no test planted",
          ),
        ),
        besides(
          "fails when a storage failure a test planted on a drain trips the in-process host's own report, or does not fail the call it names",
          inProcessCloudflare(
            "does not report a planted failure of a drain's lease release: the lease stays until it expires, and the next drain completes the workflow",
          ),
        ),
        besides(
          "fails when a case on the in-process host can end with a rejected waitUntil promise unreported, or reported without its cause",
          inProcessCloudflare("fails a case whose waitUntil work rejects after the last settle, naming the rejection"),
        ),
        besides(
          "fails when a waitUntil promise that never settles can hang the in-process host's teardown instead of failing it, naming the object",
          inProcessCloudflare(
            "fails a case whose waitUntil work never settles, naming the object, without waiting on real time",
          ),
        ),
        besides(
          "fails when a waitUntil promise that never settles can hang the in-process host's teardown while other waitUntil work keeps settling",
          inProcessCloudflare(
            "fails a case whose waitUntil work never settles beside work that keeps settling, naming the object",
          ),
        ),
        besides(
          "fails when the in-process host's settle names only the first of the defects one step raised",
          inProcessCloudflare("fails a settle that meets two defects, naming both"),
        ),
        besides(
          "fails when a teardown the in-process host stops on a defect leaves unnamed the waitUntil work that never settled",
          inProcessCloudflare("names the waitUntil work that never settles beside a defect at teardown"),
        ),
        besides(
          "fails when a teardown the in-process host stops on a held gate leaves unnamed the waitUntil work it left",
          inProcessCloudflare("names the waitUntil work a held gate leaves at teardown"),
        ),
        besides(
          "fails when the in-process host's teardown reports work in flight without the planted faults that never fired, or the other way round",
          inProcessCloudflare("names a planted fault that never fired beside the work a case left in flight"),
        ),
        besides(
          "fails when the in-process host's teardown reports as never fired a planted fault that work left in waitUntil fires while it settles",
          inProcessCloudflare(
            "counts a planted fault as fired when work the case left in waitUntil fires it at teardown",
          ),
        ),
        besides(
          "fails when the in-process host's queue read meets a stored key whose seq does not parse without naming the key",
          inProcessCloudflare("fails a read of a queue whose stored key names no seq, naming the key"),
        ),
        besides(
          "fails when TestClock.adjust can move the in-process host's time without stepping through its sleeps",
          inProcessCloudflare(
            "refuses TestClock.adjust, which would move time without stepping through the host's sleeps",
          ),
        ),
        besides(
          "fails when a refused storage call outside a gated section can go unreported by the in-process host's fake",
          fakeDurableObjectState("reports a storage call that fails outside any gated section"),
        ),
        besides(
          "fails when a blockConcurrencyWhile called synchronously inside a section waits forever in the in-process host's fake instead of dying",
          fakeDurableObjectState(
            "refuses a nested blockConcurrencyWhile, which it does not emulate, instead of waiting forever",
          ),
        ),
      ),
      postgres: notRun(
        "No test:postgres case runs MarkOnboarded; apps/backend/test/auth/Session.test.ts runs it on Better Auth's memory adapter, and only deployed suites write it on PlanetScale.",
      ),
      grants: notApplicable(grantsOnlyPrivilege("MarkOnboarded")),
      local: scheduled(
        localRedelivery(
          "redelivers a fast-failing account write until the workflow completes, with the callback backoff",
        ),
      ),
      browser: scheduledPart(
        "the workflow completing after one Finish, without another Submit; the browser stack's account write is a stub that records nothing (apps/infra/test/browser/onboarding/worker.ts), so no browser case sees the account marked",
        browserOnboarding("signs in and onboards by keyboard alone, with focus on each new screen's heading"),
      ),
      deployed: notRun(
        notDeployedSince,
        deployedOnboarding(
          "a fresh client completes onboarding through the account write, repeats change nothing, and /api/me turns onboarded",
        ),
        deployedAuth(
          "through the app origin, a live read follows onboarding to Completed by the real account write, and /api/me turns onboarded",
        ),
        deployedRestricted(
          "a password client signs up, verifies, signs in, completes onboarding through the Website and signs out",
        ),
        deployedRotation(
          "gate 3: the real auth Worker serves sign-up, session lookup, account completion and sign-out on generation A",
        ),
      ),
    },
  },
  queueRecovery: {
    area: "onboarding",
    title:
      "A delivery that is slow, fails, hangs or loses its answer is delivered again by the patched Domain queue, without another command",
    cells: {
      check: scheduledPart(
        "a backstop that finds the lease busy moving its drain to the lease's expiry, a scheduled command's backstop staged in its alarm pass with no attempts, a busy kick after that commit scheduling nothing, a holder that outlives its lease leaving its successor's row and lease, a drain whose lease another drain took, as it listed or acknowledged a row, starting and acknowledging no further row, a foreign numeric or structured lease waited out, a corrupt one stopping the queue with its wake, a refused reschedule keeping its retry, a failed release keeping the lease until it expires, and a backstop whose row and lease release both fail logging both in one Cause, on the in-process host, which runs the patched Domain queue over Alchemy's alarm scheduler on a virtual clock; Domain.InMemory has no lease or alarm, and every other fault below runs only on local workerd; the patch guard tools/vendored-repos/test/queue-wake-patch.test.ts reads the vendored source, not the behaviour",
        inProcessCloudflare(
          "overlap: the busy backstop moves its drain to the lease's expiry, and after two slow failures the recheck's kick writes the account",
        ),
        inProcessCloudflare(
          "takeover: a holder that outlives its lease cannot acknowledge or release its successor's work, on success or failure",
        ),
        inProcessCloudflare(
          "stale owner: a drain whose lease was taken acknowledges no further row, before its first row or after an acknowledgement",
        ),
        inProcessCloudflare(
          "stored leases and storage faults: a foreign lease waits out its expiry, a corrupt one stops the queue with its wake, a refused reschedule keeps its retry, and a failed release keeps the lease until it expires",
        ),
        inProcessCloudflare(
          "cleanup Cause: a backstop drain whose row and lease release both fail logs both failures, keeps its row, lease, retry and wake, and completes after the lease expires",
        ),
        inProcessCloudflare(
          "a reminder's commit in its alarm pass, while another drain holds the outbox lease: the kick schedules nothing, and the backstop, due 10 s later with no attempts, finds the lease busy and mails the reminder once at its first retry, past the lease's expiry",
        ),
      ),
      postgres: notApplicable(
        "The queue lives in Durable Object storage; what a redelivered account write does in Postgres is accountWrite's.",
      ),
      grants: notApplicable(
        "The queue lives in Durable Object storage; what a redelivered account write does in Postgres is accountWrite's.",
      ),
      local: scheduledPart(
        "a delivery that hangs until workerd resets its policy, rows a crashed policy committed, and a delivery whose answer was lost, each delivered again, and a busy kick after its alarm pass ended keeping its rows, backstop and wake; no local-runtime case delivers a row that waited out a busy lease",
        localRedelivery(
          "aggregate outbox: a policy receive that hangs past the outbox backstop until workerd resets the policy is redelivered without another Submit",
        ),
        localRedelivery(
          "crash: rows a policy committed before it crashed, ahead of their kick, reach the restarted instance",
        ),
        localRedelivery(
          "view outbox: a View's delivery that hangs past the View's backstop until workerd resets its policy is redelivered without another command",
        ),
        localQueueFaults(
          "ended pass: a kick whose alarm pass has finished finds the lease busy, schedules nothing, and keeps its rows, its backstop and its wake",
        ),
        localQueueFaults(
          "lost answer: a delivery the policy committed but whose answer was lost is not staged again, and a new workerd process over the same storage completes the workflow without another Submit",
        ),
      ),
      browser: notApplicable("The queue has no screen; a browser cannot inject a queue fault."),
      deployed: notRun("No deployed case injects a queue fault."),
    },
  },
  accountResolution: {
    area: "onboarding",
    title:
      "An account the auth Worker cannot onboard is recorded once as needing resolution, only where the stage binds ACCOUNT_RESOLUTION=record, and is written no more",
    cells: {
      check: scheduled(
        storyOnboarding("refuses every resolution command whose sender has no record authority, and records nothing"),
        storyOnboarding("refuses to retry or abandon a retained resolution without record authority, and keeps it"),
        storyOnboarding("records a confirmed unwritable account once, then records no recheck, submit or completion"),
        storyOnboarding("records no resolution for an attempt that is not the pending one"),
        storyOnboarding(
          "retries as the next attempt, ignores the earlier attempt's completion, and completes on the write",
        ),
        storyOnboarding("keeps an abandoned account write, so no later retry, completion or submit records anything"),
        hostedApi("records a confirmed unwritable account once, acknowledges it, and writes it no more"),
        inProcessCloudflare(
          "record: the 2-minute recheck fires at 120 s for an attempt that required resolution, and no write follows it",
        ),
        hostedApi("starts no account write for a repeated Submit staged behind a write that required resolution"),
        hostedApi("starts no account write for a staged delivery or recheck whose attempt already required resolution"),
        hostedApi("starts no account write for a staged delivery whose attempt was abandoned"),
        hostedApi("writes a retried account once, for the new attempt, and not for the staged delivery of the old one"),
        hostedApi(
          "records, retries and abandons nothing on a Worker without a valid ACCOUNT_RESOLUTION, even from retained resolutions",
        ),
        hostedApi("fails, rather than acknowledges, a delivery whose resolution the Worker's authority refuses"),
        hostedApi("keeps retained resolutions after a record-to-retry rollback, and its queued work records none"),
        hostedApi(
          "rebuilt under retry on the storage where record required resolution, writes the account no more when the 2-minute recheck fires there",
        ),
        hostedApi("with ACCOUNT_RESOLUTION=record, records each transition once, for its own attempt only"),
        hostResolutionFaults(
          "saves a resolution whose send failed before or after its commit without a resubmit, and keeps it across a restart that rolls the writer back",
        ),
        accountStatus("reports each not-onboardable account as not writable, keeping the auth Worker's reason"),
        accountStatus(
          "retries a not-onboardable account unless ACCOUNT_RESOLUTION is record, so a default deploy records none",
        ),
        missingAuthority("is refused every account resolution, as is one whose authority is not record"),
        pageScene(
          "an account that needs resolution shows a lasting notice and keeps watching, and later frames return to waiting and the dashboard",
        ),
        onboardingPageScene(
          "an account that needs resolution shows a lasting notice and keeps watching, and later frames return to waiting and the dashboard",
        ),
        pageScene(
          "an abandoned account setup says it stopped, sends nothing and keeps watching, so a later frame still replaces it",
        ),
        onboardingPageScene(
          "an abandoned account setup says it stopped, sends nothing and keeps watching, so a later frame still replaces it",
        ),
        pageScene(
          "a submit whose watch reaches a resolution notice before its reply keeps the notice when the reply lands",
        ),
        onboardingPageScene(
          "a submit whose watch reaches a resolution notice before its reply keeps the notice when the reply lands",
        ),
        composeAuth("binds ACCOUNT_RESOLUTION=record on the Onboarding Worker only when the stage records resolutions"),
        composeAuth("the %s stack binds the switches its stage settings turn on"),
      ),
      postgres: notApplicable(
        "test:postgres runs the auth Worker on Postgres and no onboarding model, so it cannot record a resolution. MarkOnboarded's refusal of an account it cannot onboard is the condition the workflow records, a precondition, and no test:postgres case runs it.",
      ),
      grants: notApplicable(grantsOnlyPrivilege("MarkOnboarded or record its refusal")),
      local: scheduled(
        localResolution(
          "records an account the auth Worker cannot onboard once through the gateway and the record binding, keeps it across requests, shows it on the watch, and old clients still decode it",
        ),
        besides(
          "a redeploy of the real Onboarding entry without the binding, over the same storage, keeps a stored resolution readable and refuses its maintenance writers with 403",
          localMaintenance(
            "without a capability the ingress reaches an entry that answers maintenance 503 and serves clients, and without record it refuses commands 403 and still inspects",
          ),
        ),
      ),
      browser: scheduled(
        browserOnboarding(
          "an account that cannot be set up shows a lasting notice, focuses its heading and keeps watching",
        ),
      ),
      deployed: notRun(
        notDeployedSince,
        deployedMaintenance(
          "phase 1: through Cloudflare's edge no near spelling, other method, upgrade or oversized body reaches a decision, a near spelling with a wrong key stops at admission, and the same request with the right key records",
        ),
        deployedMaintenance(
          "phase 1: the CLI inspects, retries and abandons through the deployed ingress with literal receipts, and refuses a conflict, a stale attempt, a missing target and a wrong key",
        ),
        deployedRetention(
          "a case opened on Cloudflare is reviewed, warned and expired on time, erased in the EU, restarted and reapplied",
        ),
      ),
    },
  },
  ownerResolution: {
    area: "onboarding",
    title:
      "The owner inspects, retries or abandons one stuck account write with pnpm client-maintenance, through an opt-in ingress, and a resend returns the first decision",
    cells: {
      check: scheduled(
        resolveResolution(
          "retries as the next attempt, replies the decision, and the account write completes the workflow",
        ),
        resolveResolution("abandons the attempt, replies the decision, and writes no account"),
        resolveResolution(
          "answers a resend with another action or attempt with the first decision, and records nothing",
        ),
        resolveResolution("refuses a sender without record authority, records nothing, and reserves no request id"),
        maintenanceApi("the owner reaches only the account resolution, never a scheduled case timer"),
        maintenanceApi("every maintenance request checks its command id before any other middleware runs"),
        maintenanceRequestId(
          "sends a request under a commandId no client owns, even one whose user id is maintenance:v1",
        ),
        maintenanceRequestId("accepts only a lowercase UUID v4 as a request id"),
        maintenanceInspection("shows an open case's outcome with its clock, and nothing of its profile"),
        maintenanceInspection("shows a pending write without a case as it was, with no clock"),
        receiver(
          "retries one stuck account write for an admitted request, and a later resend returns that first decision",
        ),
        receiver("abandons one stuck account write for an admitted request, and writes the account no more"),
        receiver(
          "refuses a request without the current capability before Domain looks up a receipt, so its id later records once",
        ),
        receiver("inspects one target's account write for an admitted request, and reads nothing for a refused one"),
        receiver("replays an accepted decision to a rotated capability, and to no expired, revoked or disabled one"),
        receiver(
          "answers only an NDJSON POST to its one path, and keeps the key, cookie and profile out of its logs and traces",
        ),
        ingressWorker(
          "answers 503 with no detail and logs only the error tag when the Onboarding binding rejects or is missing",
        ),
        ingressWorker("hands a Defect frame back byte for byte with its status, and logs none of it"),
        maintenanceCli(
          "prepare mints one lowercase v4 id, writes it mode 0600 with its command id, refuses to overwrite, and sends nothing",
        ),
        maintenanceCli(
          "send posts the file's exact request with the credential only in Authorization, and saves the receipt mode 0600",
        ),
        maintenanceCli(
          "inspect prints the stage and the outcome's fields, posts the target in the body, and nothing else",
        ),
        maintenanceCli(
          "the process exits 0 accepted, 1 nothing sent, 2 not applied, 3 conflict, 4 unconfirmed and 5 refused at the entry, printing only its outcome",
        ),
      ),
      postgres: notApplicable(
        "Decided in Durable Object storage behind the maintenance capability, with no session; the account write a retry starts is accountWrite's.",
      ),
      grants: notApplicable(
        "Decided in Durable Object storage behind the maintenance capability, with no session; the account write a retry starts is accountWrite's.",
      ),
      local: scheduled(
        localMaintenanceCli(
          "prepare, inspect and send a retry and an abandon through the real ingress, and save literal 0600 receipts",
        ),
        localMaintenanceCli(
          "an answer lost after the commit is unconfirmed, and the unchanged resend gets the original receipt with no second decision",
        ),
        localMaintenance(
          "the real ingress carries an admitted retry, abandon and inspect into the recording Onboarding entry",
        ),
      ),
      browser: notApplicable("Maintenance is a command-line tool with no screen."),
      deployed: notRun(
        notDeployedSince,
        deployedMaintenance(
          "phase 1: the deployed graph has one hop, from the public ingress to the private Onboarding Worker, and only Onboarding holds the capability",
        ),
        deployedMaintenance(
          "phase 1: through Cloudflare's edge no near spelling, other method, upgrade or oversized body reaches a decision, a near spelling with a wrong key stops at admission, and the same request with the right key records",
        ),
        deployedMaintenance(
          "phase 1: the CLI inspects, retries and abandons through the deployed ingress with literal receipts, and refuses a conflict, a stale attempt, a missing target and a wrong key",
        ),
        deployedMaintenance(
          "phase 1: an answer dropped or replaced after the commit is unconfirmed and saves no receipt, and the unchanged resends return one identical receipt",
        ),
        deployedMaintenance(
          "phase 1: after a redeploy that changes the Onboarding Worker's recorded metadata hash, inspect answers and the accepted requests resent unchanged return byte-identical receipts",
        ),
        deployedMaintenance(
          "phase 2: writers switched to retry refuse a send at the entry while inspect answers, and removing maintenance takes the ingress and every capability binding away",
        ),
        deployedMaintenance(
          "phase 2: no CLI output, request or receipt file holds the key, the wrong key, the profile or the email, which the credentials, the stored state and the injected fault held",
        ),
      ),
    },
  },
  reminders: {
    area: "onboarding",
    title:
      "An incomplete workflow is reminded 12 hours, one week and one month after its last activity, each reminder mailed once, and never once it is submitted",
    cells: {
      check: scheduled(
        remindersStory("fires the 12-hour, one-week and one-month reminders after the start"),
        remindersStory("restarts the clock on new activity, so the earlier generation's timers record nothing"),
        remindersStory("keeps the clock when a repeated step records nothing"),
        remindersStory("never reminds or churns a workflow in Finishing, even with timers armed before the submit"),
        remindersStory("never reminds or churns a completed workflow"),
        reminders("mails each reminder once when the activity that armed it is delivered again after it fired"),
        reminderDelivery("sends each reminder whose generation is still incomplete when it runs"),
        reminderDelivery("sends nothing for reminders that run after the submit"),
        reminderDelivery("ends a delivery whose mail has not finished after 9 seconds, under the 10-second backstop"),
        reminderMail("mails the 12-hour copy to the address GetContact returns, presenting the account write key"),
        reminderMail("renders each stage's own subject, and the last reminder says it is the last"),
        reminderMail("reports a user without a contact as undeliverable, so the policy acknowledges it"),
        reminderMail("reports a message the provider rejects as undeliverable, logging only the provider's code"),
        reminderMail("reports every failure that may pass on a later try as unavailable, so the policy redelivers it"),
        reminderMail("gives up on an attempt that has not finished after 8 seconds, as unavailable"),
        reminderRecorder("records each reminder under its recipient and record time, in send order, and sends nothing"),
        reminderRecorder("reports a failed KV write as unavailable mail, so the policy redelivers the reminder"),
        hostedApi("mails each due reminder once to the owner's address, and none after the owner stops reminders"),
        hostedApi("fails a reminder the mail service cannot take yet, so the platform redelivers it, without a send"),
        hostedApi("serves no reminder or churn command, so no client can send one"),
        inProcessCloudflare(
          "redelivers a reminder whose first delivery fails, and mails it once, under the same delivery key",
        ),
      ),
      postgres: notApplicable(
        "test:postgres runs the auth Worker on Postgres and no onboarding model or mailer, so it sends no reminder. The address GetContact reads is a precondition of the mail, and no test:postgres case reads it.",
      ),
      grants: notApplicable(grantsOnlyPrivilege("GetContact or send a reminder")),
      local: notRun(
        "No local workerd case delivers a reminder; the redelivery of a failed one runs on the in-process host, under check.",
      ),
      browser: notApplicable("A reminder is mail; the browser suite has no mailbox."),
      deployed: notRun(
        notDeployedSince,
        deployedOnboarding(
          "the 12 h, 1 w and 1 m reminders are recorded in order, churn follows the last, and a step afterwards resumes with new timers",
        ),
        deployedOnboarding("a SaveProfile before the first reminder moves it to the save's time"),
      ),
    },
  },
  churn: {
    area: "onboarding",
    title:
      "A workflow churns one day after its last reminder, and the client's next step resumes it at the step it left",
    cells: {
      check: scheduled(
        remindersStory("churns one day after the last reminder, keeping the step to resume"),
        remindersStory("resumes on a start that changes nothing else, and arms a new generation"),
        remindersStory("resumes and accepts the terms in one step, and only the newest generation reminds"),
        remindersStory("refuses a step the resumed state refuses and stays churned"),
        remindersStory("resumes into a submit from a churned ReadyToSubmit, which completes"),
        hostedApi(
          "churns an idle workflow a month and a day after its last activity, and the owner's next step resumes it",
        ),
        pageStory("a churned workflow shows the step it stopped at, and taking that step resumes it"),
        onboardingPageStory("a churned workflow shows the step it stopped at, and taking that step resumes it"),
        pageScene("shows a churned workflow at the step it stopped at ($name)"),
        onboardingPageScene("shows a churned workflow at the step it stopped at ($name)"),
        pageScene("resumes a churned workflow from its step"),
        onboardingPageScene("resumes a churned workflow from its step"),
      ),
      postgres: notApplicable(noOnboardingPostgres),
      grants: notApplicable(noOnboardingRole),
      local: scheduledPart(
        "the churn after the last reminder, which keeps the step to resume; no local-runtime case resumes a churned workflow",
        localChurnExpiry(
          "arms the expiry at the churn, erases the profile from storage after the period, and lets the client start again",
        ),
      ),
      browser: notRun("No browser case churns a workflow."),
      deployed: notRun(
        notDeployedSince,
        deployedOnboarding(
          "the 12 h, 1 w and 1 m reminders are recorded in order, churn follows the last, and a step afterwards resumes with new timers",
        ),
      ),
    },
  },
  stopReminders: {
    area: "onboarding",
    title:
      "A client stops reminders from the mail's link, recorded once, and the stop holds through every later step, churn, expiry and erase",
    cells: {
      check: scheduled(
        stopReminders("records the stop once, after which no reminder is due, while churn still happens"),
        stopReminders("keeps reminders stopped through every later step and a resume after churn"),
        stopReminders("keeps reminders stopped when the first step saves the profile without a start"),
        stopReminders("leaves a workflow that still wants reminders reminded"),
        stopReminders("records the stop once after the client has submitted, without changing the progress it replies"),
        stopReminders("refuses another client, who cannot stop the owner's reminders"),
        stopReminders("records the stop on a churned workflow without resuming it"),
        caseErasureStory(
          "keeps a stop sent while Finishing through expiry, erase and restart, so no reminder falls due",
        ),
        caseErasureStory("keeps a stop sent while Expired through erase and restart, so no reminder falls due"),
        reminderDelivery("sends nothing for reminders that run after the client stopped them"),
        pageCommand("entering from the stop link calls stopReminders once for the user, and reports the reply"),
        onboardingPageCommand(
          "entering from the stop link calls stopReminders once for the user, and reports the reply",
        ),
        pageCommand("a refused or unreachable stop maps to its problem by tag"),
        onboardingPageCommand("a refused or unreachable stop maps to its problem by tag"),
        pageStory(
          "entering from the stop link sends one StopReminders beside the start, and a click while it runs sends no second",
        ),
        onboardingPageStory(
          "entering from the stop link sends one StopReminders beside the start, and a click while it runs sends no second",
        ),
        pageStory("the stop link reaching a page already open sends one stop, and again while it runs sends no second"),
        onboardingPageStory(
          "the stop link reaching a page already open sends one stop, and again while it runs sends no second",
        ),
        pageStory("a stop's reply changes only the reminder notice, never the watched progress"),
        onboardingPageStory("a stop's reply changes only the reminder notice, never the watched progress"),
        pageStory("entering without the stop link sends no StopReminders"),
        onboardingPageStory("entering without the stop link sends no StopReminders"),
        pageStory("a failed stop offers a retry, which sends the stop again and confirms it"),
        onboardingPageStory("a failed stop offers a retry, which sends the stop again and confirms it"),
        pageScene("a stop in flight shows that reminders are being turned off, above the page"),
        onboardingPageScene("a stop in flight shows that reminders are being turned off, above the page"),
        pageScene("shows the answer to a stop without an error ($name)"),
        onboardingPageScene("shows the answer to a stop without an error ($name)"),
        pageScene("a failed stop shows why and retries until it works"),
        onboardingPageScene("a failed stop shows why and retries until it works"),
        appScene("signing in from the mail's stop link stops reminders once, then confirms it on the onboarding page"),
        appScene(
          "a signed-in visitor who follows the stop link stops reminders once, and the redirect clears the link",
        ),
        appScene("a signed-out visitor who follows the stop link is redirected to the login page with the link"),
        appStory(
          "stops reminders once for a signed-in visitor who follows the stop link inside the app, then clears the link",
        ),
        appStory("sends no second stop when the link is followed again while the first stop runs"),
        appStory("stops reminders for a signed-in visitor sent to the login page the link led to"),
        appStory("sends no stop for a signed-in visitor who moves to /onboarding without the link"),
        appStory("keeps the stop through a signed-out visitor's redirect to the login page"),
        appStory("hands the stop to a sign-in in flight without restarting it or lifting its guard"),
        appInit(
          "stops reminders once for a signed-in visitor of the mail's link, then clears the link from the address",
        ),
        appInit("stops reminders for a signed-in visitor who reloads the login page the link led to"),
        appInit("keeps the stop through the redirect of a signed-out visitor to the login page"),
        appInit("sends no stop for a signed-in visitor of /onboarding without the link"),
        appRoute("reads the mail's stop link, with or without a value, and its absence"),
        appRoute("prints the stop only when it is asked for"),
      ),
      postgres: notApplicable(noOnboardingPostgres),
      grants: notApplicable(noOnboardingRole),
      local: scheduledPart(
        "the stop holding through the later steps, a churn, an expiry and its erase; no local-runtime case starts a stopped client again after an erase, or reads back that a second stop records nothing",
        localLedger(
          "(a) re-expires a workflow restored to before its case opened above every seen seq, so CaseErasure erases and confirms it",
        ),
        localAccountDeletion(
          "reapply expires again a churned workflow restored to before its expiry, so its profile is erased again",
        ),
      ),
      browser: notRun("No browser case opens the stop link."),
      deployed: notRun(
        notDeployedSince,
        deployedOnboarding("StopReminders after the first reminder records no further reminder, and churn still lands"),
      ),
    },
  },
  workflowExpiry: {
    area: "onboarding",
    title:
      "An abandoned workflow expires 59 days after its churn, its profile is erased, and the client can start again",
    cells: {
      check: scheduled(
        expireWorkflow(
          "expires a churned workflow of its generation to NotStarted, keeping the stopped reminders and no profile",
        ),
        expireWorkflow(
          "expires an incomplete workflow of its generation whose churn has not fired, and a late churn records nothing",
        ),
        expireWorkflow("records nothing for an earlier generation, after a resume or a later step"),
        expireWorkflow(
          "records nothing for an earlier generation of a workflow that churned again, then expires the latest",
        ),
        expireWorkflow("records nothing once the workflow is submitted, completed or deleted, nor before it starts"),
        expireWorkflow("lets the client start again after the expiry"),
        remindersStory("expires a churned workflow the set period after its churn, keeping a stop, and erases it"),
        remindersStory(
          "records nothing for the expiry of a generation resumed before it, and expires the resumed one later",
        ),
        remindersStory("arms the expiry when the workflow churns, though no activity it saw armed one"),
        remindersStory("runs the period from the churn's commit time, not from the last activity"),
        remindersStory("schedules no expiry while the period is unset, so a churned workflow stays churned"),
        reminders(
          "finds the workflow resumed: arms nothing for the old churn, and the later churn expires on its own clock",
        ),
        reminders("finds a later churn: arms that churn's job at that churn's time, once"),
        reminders("replaces an expire:1 an activity armed with the churn's later time"),
        reminderOffsets("refuses a churn expiry period that is zero, negative or infinite"),
        reminderOffsets("accepts a positive period, and holds the owner's 59 days after churn by default"),
        caseErasure("erases the history through the expiry, and leaves the auth account alone"),
        caseStore(
          "records a workflow expiry, then erases its history cancelling no job, then every other policy's rows",
        ),
        caseStore("purges no policy when the stored workflow is behind the workflow expiry"),
        caseStore("erases nothing of an expired workflow and is unavailable when the ledger cannot record it"),
      ),
      postgres: notApplicable(noOnboardingPostgres),
      grants: notApplicable(noOnboardingRole),
      local: scheduled(
        localChurnExpiry(
          "arms the expiry at the churn, erases the profile from storage after the period, and lets the client start again",
        ),
      ),
      browser: notRun("No browser case churns a workflow."),
      deployed: notRun(noDeployedCase),
    },
  },
  caseRetention: {
    area: "onboarding",
    title:
      "An unresolved account case is reviewed at 7 days, warned at 28 and expired at 30 from its first permanent failure; the expiry erases its personal data and the client can start again",
    cells: {
      check: scheduled(
        caseRetentionStory("reviews at 7 days, warns at 28 and expires at 30 from the first permanent failure"),
        caseRetentionStory("keeps every timer at its first time across a retry and a second failure"),
        caseRetentionStory("reviews a case once when a retry fails again after its review"),
        caseRetentionStory("records nothing for a timer that names another case's opening seq"),
        caseRetentionStory("expires an abandoned case at its deadline"),
        caseRetentionStory(
          "expires a case whose retried write is still pending, and its late success completes nothing",
        ),
        caseRetentionStory("expires a resolved case's history at its first deadline, keeping the completed profile"),
        caseRetentionStory(
          "refuses maintenance on a case at its deadline though its expiry has not fired, and records nothing",
        ),
        caseRetentionStory("skips the account write when its delivery runs past the deadline before the expiry fires"),
        caseRetention("raises the review alert once when the case's opening event is delivered again after the review"),
        caseAlerts("raises the review alert of a case that is still open when it runs"),
        caseAlerts("raises nothing for a review alert that runs after the case resolved"),
        caseAlerts("raises only the expiry for a review alert that runs after the case expired"),
        caseErasureStory(
          "erases the history through the expiry event, alerts, and starts the workflow over at the next seq",
        ),
        caseErasureStory(
          "acknowledges a store behind the expiry with no alert and no confirmation, leaving it Expired",
        ),
        caseErasureStory("records nothing for any erase but the one the expired workflow names"),
        caseErasure("erases it, raises its alert and confirms it"),
        caseErasure("dies on an unavailable store, so the delivery is redelivered, and confirms nothing"),
        caseStore("erases an unresolved case with every timer of the expired workflow, then every other policy's rows"),
        caseStore("erases a resolved case with only that case's timers, keeping the completed workflow's own"),
        caseStore(
          "dies when the progress view has not applied the erase yet, after erasing the history, so it is redelivered",
        ),
        progress("holds for the progress of Expired and Deleted and of no other state"),
        progress(
          "holds across a transition only when an account case expires unresolved, a workflow expires or an account is deleted",
        ),
        progress("holds for no frame when no profile was shown"),
        builtAtRunTime(
          "apps/backend/test/scenarios/case-retention.fast.test.ts",
          "each case is a scenario of apps/backend/test/scenarios/retention/scenarios.ts, registered by its title, so the fast and the full mode share one list: the 12 retention cases of the in-process host, from erasing an expired case through repeating a resolved erase after a crash. The titles are built at run time, so the plan check does not see them: deleting or renaming a scenario passes it",
        ),
        maintenanceInspection("shows an expired case as Expired, with when it opened and expired"),
        maintenanceInspection("shows a resolved case's clock until it expires, and none after"),
        pageStory("drops the erased profile from the form and opens no step until the watch starts over"),
        onboardingPageStory("drops the erased profile from the form and opens no step until the watch starts over"),
        pageStory("a reconnect that skips the expired frame still drops the erased profile from the form"),
        onboardingPageStory("a reconnect that skips the expired frame still drops the erased profile from the form"),
        pageStory("what the visitor types after the erase survives the frames that follow"),
        onboardingPageStory("what the visitor types after the erase survives the frames that follow"),
        pageScene("shows a notice with no step while the case is erased, then the watch opens an empty profile form"),
        onboardingPageScene(
          "shows a notice with no step while the case is erased, then the watch opens an empty profile form",
        ),
        pageScene(
          "a submit in flight when the case expires shows the notice, and its refusal leaves it until the watch moves on",
        ),
        onboardingPageScene(
          "a submit in flight when the case expires shows the notice, and its refusal leaves it until the watch moves on",
        ),
      ),
      postgres: notApplicable(noOnboardingPostgres),
      grants: notApplicable(noOnboardingRole),
      local: scheduledPart(
        "an expiry, its erase and its confirmation through the real case timers; no local-runtime case observes the review or the warning, or a client starting again from the erased case without a restore",
        localLedger(
          "(a) re-expires a workflow restored to before its case opened above every seen seq, so CaseErasure erases and confirms it",
        ),
      ),
      browser: scheduled(
        browserOnboarding(
          "an expired account case announces that its details are being removed, offers no step, and starts over with an empty form",
        ),
      ),
      deployed: notRun(
        notDeployedSince,
        deployedRetention(
          "a case opened on Cloudflare is reviewed, warned and expired on time, erased in the EU, restarted and reapplied",
        ),
      ),
    },
  },
  erasureLedger: {
    area: "onboarding",
    title:
      "Every erase is first recorded in the client's EU erasure ledger, with no profile, and each row is deleted 37 days after its latest record",
    cells: {
      check: scheduled(
        ledgerEntries("deletes a row once its window has passed and arms the alarm for the next row"),
        ledgerEntries(
          "expires the other rows past one it cannot decode, keeps that one with a pass armed, and logs it",
        ),
        ledgerEntries("arms the alarm again an hour later when the expiry pass cannot reach storage"),
        caseStore("erases nothing and is unavailable when the ledger cannot record the erasure"),
        besides(
          "an unreachable ledger object fails the record as unavailable, the answer on which CaseStore erases nothing",
          ledger("logs which failure made a record unavailable when the object cannot be reached"),
        ),
        hostLedger("the ledger's alarm deletes an entry exactly when its retention window has passed"),
        hostLedger(
          "reports nothing to erase for an entry ahead of a workflow that never started, moves it past the entry, and keeps one entry for a repeated write",
        ),
      ),
      postgres: notApplicable(noOnboardingPostgres),
      grants: notApplicable(noOnboardingRole),
      local: scheduled(localLedger("deletes a ledger entry once its retention window has passed")),
      browser: notApplicable("The ledger has no screen."),
      deployed: notRun(
        notDeployedSince,
        deployedRetention(
          "a case opened on Cloudflare is reviewed, warned and expired on time, erased in the EU, restarted and reapplied",
        ),
      ),
    },
  },
  restoreReapply: {
    area: "onboarding",
    title:
      "After a restore of a client's aggregate, pnpm client-maintenance reapply erases restored personal data again and moves the workflow past every seq its readers saw",
    cells: {
      check: scheduled(
        deleteRestored(
          "deletes a workflow restored to before its deletion under the request's own time, so CaseErasure erases it and deletes the auth user",
        ),
        deleteRestored("records nothing for a workflow that is already deleted"),
        expireRestoredCase(
          "expires a workflow restored to before the case opened, so CaseErasure erases it and starts it over",
        ),
        expireRestoredCase("expires a submitted workflow restored to before its account write failed"),
        expireRestoredCase("keeps a churned workflow's reminder preference when it expires it"),
        expireRestoredCase(
          "records nothing for a workflow that holds nothing, still holds the case, completed or expired",
        ),
        expireRestoredWorkflow(
          "expires a churned workflow restored before its expiry, under its own generation, keeping its preference",
        ),
        expireRestoredWorkflow("expires an incomplete workflow restored to an earlier generation than the erased one"),
        expireRestoredWorkflow(
          "records nothing for a workflow whose generation started after the erased expiry it names",
        ),
        expireRestoredWorkflow(
          "records nothing before the workflow starts, once it is submitted, completed or deleted",
        ),
        missingAuthority(
          "is refused every reapply command, even with the maintenance deletion or resolution authority",
        ),
        caseStore(
          "seeds the progress view after advancing the version past what every reader saw, before erasing again",
        ),
        caseStore(
          "erases every entry of a deleted workflow again, re-records each, and reports an auth user it cannot delete",
        ),
        caseStore("arms the expiry of a workflow that churned unseen by Reminders, from its churn, once"),
        receiver(
          "reapplies one target's ledger entries for an admitted request, even with writers off, answers 503 when the ledger or the auth Worker fails, and none refused",
        ),
        ingressWorker("forwards a JSON reapply to the same path, and refuses one that is not JSON"),
        maintenanceCli("reapply prints each ledger entry's outcome and posts the target to the reapply path"),
        maintenanceCli("reapply with no ledger entries prints the version it kept and that it erased nothing"),
        hostLedger(
          "(a) a second reapply, after the restarted workflow passes the first re-expiry, changes nothing of the newer workflow",
        ),
        hostLedger(
          "(b) erases a workflow whose restored expiry timer expired it again, which CaseErasure had already seen",
        ),
        hostLedger(
          "(b) re-expires a workflow restored before its expiry with no alarm above every seen seq, so CaseErasure erases it",
        ),
        hostLedger(
          "(b) re-expires a workflow restored before its expiry with no alarm whose client acted before reapply, so its profile is erased",
        ),
        hostLedger(
          "(b) re-expires a workflow restored before its expiry when an earlier reapply advanced it and then failed",
        ),
        hostLedger(
          "(c) erases a workflow restored between its expiry and the erase, and confirms it so onboarding can start again",
        ),
        hostLedger(
          "(c) completes a restored expiry CaseErasure already saw, under a ledger row with a different outcome, so the client can start over",
        ),
        hostLedger(
          "(c) completes a restored expiry CaseErasure already saw, whose ledger row has expired, so the client can start over",
        ),
        hostLedger(
          "(c) confirms a workflow restored between its erase and its confirmation, whose ledger row has expired, so the client can start over",
        ),
        hostLedger(
          "(d) leaves a workflow restored after its confirmation, and its newer workflow, as they are, past the step a restore lost",
        ),
        hostLedger(
          "advances a client without ledger entries past the seqs its policies saw, so its next step after a restore reaches Reminders",
        ),
        hostLedger(
          "deletes again a workflow restored behind a deletion entry, answers every entry with that deletion, re-records each, and deletes the auth user",
        ),
        hostLedger("reapplies nothing and keeps the version for a client without ledger entries or seen seqs"),
      ),
      postgres: notApplicable(
        "Decided in Durable Object storage behind the maintenance capability; the auth delete it repeats for a deleted workflow is accountDeletionByClient's.",
      ),
      grants: notApplicable(
        "Decided in Durable Object storage behind the maintenance capability; the auth delete it repeats for a deleted workflow is accountDeletionByClient's.",
      ),
      local: scheduled(
        localLedger(
          "(a) re-expires a workflow restored to before its case opened above every seen seq, so CaseErasure erases and confirms it",
        ),
        localLedger(
          "(a) a client restored to before its profile, who starts over and submits after reapply, reaches AccountWrite and Reminders",
        ),
        localAccountDeletion(
          "reapply expires again a churned workflow restored to before its expiry, so its profile is erased again",
        ),
        localAccountDeletion(
          "reapply finishes a deletion whose erase never ran, with no ledger row, and deletes the auth user",
        ),
      ),
      browser: notApplicable("Reapply is a command-line tool with no screen."),
      deployed: notRun(
        `${notDeployedSince} No Cloudflare restore has ever run either; the retention drill reapplies without one.`,
        deployedRetention(
          "a case opened on Cloudflare is reviewed, warned and expired on time, erased in the EU, restarted and reapplied",
        ),
      ),
    },
  },
  accountDeletionByClient: {
    area: "onboarding",
    title:
      "A client deletes their own account after a sign-in within 10 minutes; their onboarding history is erased first, then the auth user",
    cells: {
      check: scheduled(
        deleteAccount("records nothing for a repeated request, and refuses another client's in Deleted"),
        deleteAccount("refuses another client's request before the deletion, recording nothing"),
        besides(
          "the onboarding model's policies are unkeyed, the shape whose inboxes the erase purges by source; a keyed policy fails it",
          modelReaders("has only unkeyed policies, whose inboxes and seen markers the erase reads by source"),
        ),
        deleteAccount("refuses 10 minutes 1 second after the session signed in, recording nothing"),
        deleteAccount("refuses a session with no recorded sign-in, such as an impersonated one, recording nothing"),
        deleteAccount("refuses each step that would change progress and records nothing for a start or a stop"),
        deleteAccount("records nothing for any scheduled command, resolution or reapply, and refuses maintenance"),
        caseErasure(
          "erases the history through the request, then deletes the auth user, and writes no pending account",
        ),
        caseErasure("dies on a failed auth delete, so the erase and the delete are redelivered"),
        caseErasure(
          "acknowledges an account that is not a client's with one error, as its onboarding is already erased",
        ),
        caseStore(
          "records a deletion, then erases its history with every scheduled job, then every other policy's rows",
        ),
        caseStore("erases nothing of a deleted account and is unavailable when the ledger cannot record it"),
        accountStatus(
          "deletes the auth user through the auth Worker with the account write key, every time it is asked",
        ),
        accountStatus("reports an account the auth Worker will not delete as not deletable"),
        accountStatus("reports a failed or unreachable auth delete as a failed update, so the deletion is tried again"),
        hostedApi("deletes the client's own account through its Session, erasing its history before the auth user"),
        hostedApi(
          "refuses a deletion from a session that signed in over 10 minutes ago, or has no sign-in, recording nothing",
        ),
        hostedApi(
          "deletes on a resend under the id a stale session's deletion was refused under, once the client signed in again",
        ),
        reminderDelivery("sends nothing for reminders that run after the client deleted their account"),
        maintenanceInspection(
          "shows a deleted account as Deleted, with when its deletion was requested and nothing else",
        ),
        accountCommand("a first deletion goes out for the user's own workflow under a fresh id of the user's own"),
        accountCommand("a resent deletion goes out under the id it was first sent with"),
        accountCommand("signing in again sends the signed-in address and the typed password, back to the account page"),
        besides(
          "a page restored while it asks the client to confirm it's you keeps the deletion's state and holds no password",
          accountModel("the preserved application model carries no password, and restores the page with an empty one"),
        ),
        accountScene("shows who is signed in and keeps deletion closed until the client's own email address is typed"),
        accountScene("a deletion that commits signs out on this device, then reports the account deleted"),
        accountScene("a lost reply says the deletion is unconfirmed, and the retry resends under the same id"),
        accountScene(
          "a deletion refused for an old sign-in asks the client to confirm it's you, with both ways offered",
        ),
        accountScene("a correct password signs in again, then resends the deletion under the id it was refused under"),
        accountScene(
          "cancel returns to the delete form with the typed address cleared, and the next deletion gets a new id",
        ),
        accountPageCommand("a first deletion goes out for the user's own workflow under a fresh id of the user's own"),
        accountPageCommand("a resent deletion goes out under the id it was first sent with"),
        accountPageCommand(
          "signing in again sends the signed-in address and the typed password, back to the account page",
        ),
        besides(
          "the Effect UI account page's records hold no password and restore no page",
          accountPageModel(
            "the recorded page carries no password, keeps the other fields, and does not decode back, so no record restores it",
          ),
        ),
        accountPageScene(
          "shows who is signed in and keeps deletion closed until the client's own email address is typed",
        ),
        accountPageScene("a deletion that commits signs out on this device, then reports the account deleted"),
        accountPageScene("a lost reply says the deletion is unconfirmed, and the retry resends under the same id"),
        accountPageScene(
          "a deletion refused for an old sign-in asks the client to confirm it's you, with both ways offered",
        ),
        accountPageScene(
          "a correct password signs in again, then resends the deletion under the id it was refused under",
        ),
        accountPageScene(
          "cancel returns to the delete form with the typed address cleared, and the next deletion gets a new id",
        ),
        accountPageScene(
          "an expired link's address opens the delete form with its notice, which the address clean-up keeps",
        ),
        onboardingService("sends DeleteAccount for the target under the caller's command id and returns the reply"),
        onboardingService("keeps OnboardingForbidden typed"),
        onboardingService("reports the gateway's empty 503 as OnboardingUnavailable"),
        progressWatch("a watch that sees the account deleted elsewhere lands on the deleted notice"),
        appScene(
          "a sign-in link that expired or was already used lands on the account page, says so and clears the address",
        ),
        appScene("the account link opens the account page, and a deletion signs out onto the deleted notice"),
        appInit("keeps a signed-in visitor on /account and asks who is signed in"),
        appInit(
          "keeps a signed-in visitor whose sign-in link failed on /account, and clears the error from the address",
        ),
        authSession("deletes a client so its session no longer resolves, and answers a repeat as deleted"),
        authSession("refuses a superadmin as not deletable and keeps it signed in"),
        authSession("deletes when the caller presents the account write key"),
        pageScene("a watch that sees the account deleted leaves the page for the deleted notice, not the expired one"),
        onboardingPageScene(
          "a watch that sees the account deleted leaves the page for the deleted notice, not the expired one",
        ),
      ),
      postgres: scheduled(
        authSessionPostgres(
          "deletes a client with its sessions and accounts, leaves another client whole, and answers a repeat as deleted",
        ),
        authSessionPostgres("refuses a superadmin and keeps its user, sessions and accounts"),
        authSessionPostgres(
          "deletes the address's pending magic links in any case, and keeps every other address's, wildcards and near names included",
        ),
      ),
      grants: notApplicable(grantsOnlyPrivilege("DeleteAuthUser")),
      local: scheduled(
        localAccountDeletion(
          "a client's deletion through the gateway leaves no stored profile, one Deletion row and a deleted auth user, and reapply deletes a restored workflow again",
        ),
        localWwwApp(
          "the app's ClientProgress watch, open when the client deletes the account, receives the Deleted state",
        ),
      ),
      browser: scheduled(
        browserAccount(
          "a client signed in long ago confirms it's you, by link or password, and the deletion goes out again under its id",
        ),
        browserAccount(
          "a sign-in that does not renew the session says it took too long, and cancel returns to the delete form",
        ),
        browserAccount(
          "an onboarding tab open while the account is deleted in another tab leaves for the deleted notice",
        ),
        browserAccount("an onboarding tab watching when the deletion ends the session still shows the deleted notice"),
      ),
      deployed: notRun(noDeployedCase),
    },
  },
  accountDeletionByOwner: {
    area: "onboarding",
    title:
      "The owner deletes a client's account on a request from outside the app, after a preview names the account, with pnpm client-maintenance delete",
    cells: {
      check: scheduled(
        maintenanceApi("the owner's deletion surface serves only the deletion request"),
        missingAuthority("is refused a client account deletion, a client's own session included"),
        receiver(
          "deletes one client's account for an admitted request while resolution writers are off, and a resend returns its first receipt",
        ),
        receiver(
          "records a deletion for a target that never started onboarding, so its auth user is deleted and it cannot start",
        ),
        receiver("refuses a deletion without the current capability or under another command id, and deletes nothing"),
        receiver(
          "previews a deletion by user id or address while writers are off, naming the account and the workflow, and asks nothing for a refused one",
        ),
        receiver("logs each admitted owner deletion with its user id and request id, and no refused one"),
        ingressWorker(
          "forwards an NDJSON deletion to its own path, with or without the client's slash, and refuses JSON",
        ),
        ingressWorker("forwards a JSON deletion preview to its own path, and refuses NDJSON and a slash"),
        authUserDirectory("answers the auth Worker's user, and none for a user it does not hold, logging neither"),
        authUserDirectory("reports a failed lookup and a refused key as unavailable, never as a missing user"),
        authUserDirectory("reports a missing key as unavailable without calling the auth Worker"),
        authUserDirectory("reports an unreachable auth Worker as unavailable"),
        authUserDirectory("gives up on an auth Worker that has not answered after 4 seconds"),
        authSession(
          "names a client by its id or its address in any case, and anyone else as not a client, without a log line",
        ),
        maintenanceCli(
          "previews the target without --confirm and --stage: prints the stage, ingress, user id, account and state, writes the request file, and sends no deletion",
        ),
        maintenanceCli(
          "sends the previewed request file to the deletion path with --confirm and --stage, with the credential only in Authorization, and saves the receipt",
        ),
        maintenanceCli("looks an address up, and confirms and deletes the user id it resolves to"),
        maintenanceCli("a request file for another user id is refused locally and nothing is sent"),
      ),
      postgres: scheduled(
        authSessionPostgres(
          "names a client by its id or its address in any case, a superadmin as not a client, and a stranger as missing",
        ),
        authSessionPostgres(
          "deletes a client with its sessions and accounts, leaves another client whole, and answers a repeat as deleted",
        ),
      ),
      grants: notApplicable(grantsOnlyPrivilege("DescribeAuthUser or DeleteAuthUser")),
      local: scheduled(
        localMaintenanceCli(
          "writers off and an expired key are refused at the entry, also for a committed request, a confirmed deletion is admitted with writers off after its preview, a rotated key refuses the old one, and the replaced runtime returns the original receipts",
        ),
      ),
      browser: notApplicable("Owner deletion is a command-line tool with no screen."),
      deployed: notRun(noDeployedCase),
    },
  },
  contractEvolution: {
    area: "onboarding",
    title:
      "Every state, event, reply and job an earlier release stored decodes with this release, and each rollback floor is pinned by a fixture",
    cells: {
      check: scheduled(
        mixedVersion("decode every stored state"),
        mixedVersion("decode every stored event"),
        mixedVersion("decode the Progress reply of every state"),
        mixedVersion("decode every stored state, giving an incomplete one generation 0"),
        mixedVersion("cannot decode it, so its call fails instead of showing a state it does not know"),
        mixedVersion(
          "fails the state decode of a Worker or a watching tab built before retention, so rollback stops here and this www-app deploys before any release stores Expired",
        ),
        mixedVersion(
          "fail the state, event and job decode of a release built before them, so rollback stops at this release and this www-app and CLI deploy before any release stores them",
        ),
        ledgerEntries("lists a row stored before deletion and workflow expiry, which has no _tag, as a case"),
        ledgerEntries(
          "stores a case row as earlier releases did and the other kinds tagged, lists each and expires all three",
        ),
        ledgerEntries(
          "stores rows that a ledger built before the kinds reads only as cases, so rollback stops at this release",
        ),
        maintenanceCli(
          "reapply prints a deletion it erased or deleted again with the auth user's answer, a workflow expiry it expired again, and an older Worker's entry it left as recorded",
        ),
        besides(
          "pins the encoded exit of Unauthorized, AuthenticationUnavailable and ClientCommandIdRefused as the tag alone, the bytes the www-app decodes; it passed before and after those errors gained HTTP statuses",
          middlewareWire("is the tag alone, as the www-app decodes it"),
        ),
        hostReadersHold(
          "keeps a held deletion and workflow expiry for the next release, and holds that client's later case behind them",
        ),
      ),
      postgres: notApplicable(
        "The stored forms are Durable Object storage; Postgres migrations belong to the tooling area.",
      ),
      grants: notApplicable(
        "The stored forms are Durable Object storage; Postgres migrations belong to the tooling area.",
      ),
      local: notRun(
        "No local-runtime case deploys a readers release and then a writer over its storage; the hold and the hand-on across that restart run on the in-process host, in check.",
      ),
      browser: notRun("No browser case loads a page built by an earlier release."),
      deployed: notRun("No deployed suite deploys an earlier release before this one."),
    },
  },
  accessibleScreens: {
    area: "onboarding",
    title:
      "Every onboarding screen, the resolution and expired notices, a failed start and the account page have no serious or critical axe violations at 390 and 1440 px, and each new onboarding screen takes focus on its heading",
    cells: {
      check: scheduledPart(
        "each new screen's focus on its heading; no check-level test runs axe",
        pageScene("the $name screen's heading is the target its focus Command moves to"),
        onboardingPageScene("the $name screen's heading is the target its focus Command moves to"),
      ),
      postgres: notApplicable("An accessibility audit needs a rendered page; Postgres renders none."),
      grants: notApplicable("An accessibility audit needs a rendered page; a grant renders none."),
      local: notApplicable("The local-runtime suite drives the app's Services over HTTP and renders no page."),
      browser: scheduled(
        browserAccessibility("every onboarding screen has no serious or critical axe violations"),
        browserAccessibility(
          "an account that cannot be set up has no serious or critical axe violations on its notice",
        ),
        browserAccessibility("an expired account case has no serious or critical axe violations on its notice"),
        browserAccessibility(
          "a failed start has no serious or critical axe violations, focuses its heading, and retries through loading",
        ),
        browserOnboarding("signs in and onboards by keyboard alone, with focus on each new screen's heading"),
        browserAccount(
          "a client confirms, loses the reply and the session to the deletion, retries and lands on the notice",
        ),
        browserAccount(
          "a client signed in long ago confirms it's you, by link or password, and the deletion goes out again under its id",
        ),
        browserAccount(
          "a sign-in that does not renew the session says it took too long, and cancel returns to the delete form",
        ),
        browserAccount("an expired or used sign-in link lands on the account page, says so and clears the address"),
      ),
      deployed: notRun("No deployed suite opens a browser."),
    },
  },
  telemetryRedaction: {
    area: "onboarding",
    title:
      "No span the Onboarding Worker ends holds the saved profile, the account write key or the cookie in its Exit",
    cells: {
      check: scheduled(
        telemetry("ends each event span with only its outcome, and hands the caller its own result and failures"),
        telemetry("projects only the Exit: a span outside it keeps its own, and attributes inside it stay as written"),
        telemetry("the Onboarding registration gives every event a tracer that ends spans with only their outcome"),
        receiver(
          "under the Onboarding event tracer, keeps the saved profile, key, cookie and request failures out of every span's Exit, and out of no span outside it",
        ),
      ),
      postgres: notApplicable(
        "Spans end in the Onboarding Worker and its objects; neither Postgres nor a role holds one.",
      ),
      grants: notApplicable(
        "Spans end in the Onboarding Worker and its objects; neither Postgres nor a role holds one.",
      ),
      local: scheduled(
        localMaintenance(
          "under the Onboarding event tracer no Worker or Durable Object span ends with an Exit holding the profile, which the natural tracer keeps",
        ),
        localMaintenance(
          "a data-bearing defect thrown inside the aggregate Durable Object records nothing and ends no owner span holding it",
        ),
      ),
      browser: notApplicable("Spans are not visible to a browser."),
      deployed: notRun(
        "No deployed case reads an ended span, so none observes what its Exit holds. client-maintenance.test.ts's phase 1 checks only that each Worker's trace setting is on, which does not prove it.",
      ),
    },
  },
} satisfies { readonly [id: string]: ProofPromise };

export type PromiseId = keyof typeof promises;

// The files each promise depends on, beside its tests, as executor keeps its fileGuards
// (executor:e2e/file-guards.ts). A run record keeps each file's blob id, so the check can say which changed since.
// `pnpm proof plan check` reads this object with oxc from this file at each record's commit (guardedIn in
// PlanCheck.ts), so keep it a literal with plain keys: a helper, a spread or a computed key fails every record.
export const fileGuards = {
  "packages/onboarding/src/Client/ClientOnboarding.aggregate.ts": [
    "stepsInOrder",
    "ownWorkflowOnly",
    "accountWrite",
    "accountResolution",
    "churn",
    "stopReminders",
    "workflowExpiry",
    "caseRetention",
    "accountDeletionByClient",
    "accountDeletionByOwner",
    "restoreReapply",
  ],
  "packages/onboarding/src/Client/ownWorkflow.ts": ["ownWorkflowOnly"],
  "packages/onboarding/src/ClientCommandId.ts": ["clientCommandIds"],
  "packages/onboarding/src/Client/ClientProgress.view.ts": ["liveProgress"],
  "packages/onboarding/src/Client/AccountWrite.policy.ts": ["accountWrite", "accountResolution"],
  "packages/onboarding/src/Client/Reminders.policy.ts": ["reminders", "churn", "workflowExpiry"],
  "packages/onboarding/src/Client/ReminderDelivery.policy.ts": ["reminders", "stopReminders"],
  "packages/onboarding/src/Client/AccountCaseRetention.policy.ts": ["caseRetention"],
  "packages/onboarding/src/Client/CaseErasure.policy.ts": [
    "caseRetention",
    "workflowExpiry",
    "accountDeletionByClient",
    "accountDeletionByOwner",
  ],
  "apps/backend/src/onboarding/Session.ts": ["ownWorkflowOnly", "clientCommandIds"],
  "apps/backend/src/onboarding/AccountStatus.ts": ["accountWrite", "accountResolution", "accountDeletionByClient"],
  "apps/backend/src/onboarding/CaseStore.ts": [
    "caseRetention",
    "workflowExpiry",
    "erasureLedger",
    "restoreReapply",
    "accountDeletionByClient",
  ],
  "apps/backend/src/onboarding/ReminderMail.ts": ["reminders"],
  "apps/backend/src/onboarding/RequestBounds.ts": ["requestBounds"],
  "apps/backend/src/onboarding/worker.ts": ["stepsInOrder", "accountWrite", "requestBounds", "telemetryRedaction"],
  "apps/backend/src/onboarding/composeOnboarding.ts": ["stepsInOrder", "accountWrite", "reminders"],
  "apps/backend/src/onboarding/ledger/ledgerEntries.ts": ["erasureLedger", "contractEvolution"],
  "apps/backend/src/onboarding/maintenance/clientMaintenanceReceiver.ts": [
    "ownerResolution",
    "accountDeletionByOwner",
    "restoreReapply",
  ],
  "apps/backend/src/api/OnboardingRoutes.ts": ["gatewayForward"],
  "apps/backend/src/api/Forward.ts": ["gatewayForward"],
  "apps/backend/src/auth/Session.ts": ["accountWrite", "accountDeletionByClient", "accountDeletionByOwner"],
  "apps/www-app/src/blocks/loggedIn/blocks/onboarding/update.ts": ["optimisticSteps", "liveProgress"],
  "apps/www-app/src/blocks/loggedIn/blocks/onboarding/subscription.ts": ["liveProgress"],
  "apps/www-app/src/blocks/loggedIn/blocks/account/update.ts": ["accountDeletionByClient"],
  "tools/client-maintenance/src/main.ts": ["ownerResolution", "accountDeletionByOwner", "restoreReapply"],
  "patches/@alchemy.run__domain@2.0.0-beta.87.patch": [
    "oneCommandAtATime",
    "queueRecovery",
    "liveProgress",
    "caseRetention",
    "restoreReapply",
    "accountDeletionByClient",
  ],
} satisfies { readonly [file: string]: ReadonlyArray<PromiseId> };
