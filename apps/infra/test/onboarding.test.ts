import * as Alchemy from "alchemy";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import * as Array from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import type * as RpcClientError from "effect/rpc/RpcClientError";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import type * as Types from "effect/Types";
import * as Pg from "pg";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Domain from "@alchemy.run/domain";
import * as Test from "@alchemy.run/test/Vitest";
import { assert } from "@effect/vitest";

import { MailRecords } from "@pourover/backend/auth/MailRecorder";
import { type RecordedReminder, ReminderRecords } from "@pourover/backend/onboarding/ReminderRecorder";
import { user } from "@pourover/db/schema";
import { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import { ClientCommandIdRefused, makeClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { OnboardingForbidden } from "@pourover/onboarding/OnboardingForbidden.rejection";
import { Progress } from "@pourover/onboarding/Progress";
import { AuthenticationUnavailable, Unauthorized } from "@pourover/onboarding/Session.middleware";
import { StepNotAllowed } from "@pourover/onboarding/StepNotAllowed.rejection";
import { UserId } from "@pourover/onboarding/UserId";

import { providers } from "../src/providers.ts";
import { composeTestStack, onboardingTest, reminderOffsets } from "./composeTestStack.ts";
import {
  type Browser,
  GatewayWithoutUrl,
  type RunContext,
  type ScenarioContext,
  ScenarioStepFailed,
  authError,
  awaitRecordedReminders,
  destroyUnlessKept,
  meAs,
  observed,
  openBrowser,
  openOnboarding,
  password,
  runScenario,
  sessionCookie,
  signIn,
  signUpVerified,
} from "./Scenario.ts";

const Refusal = Schema.toCodecJson(
  Schema.Union([
    StepNotAllowed,
    OnboardingForbidden,
    Unauthorized,
    AuthenticationUnavailable,
    ClientCommandIdRefused,
    Domain.ConsistencyTimeout,
    Domain.CommandIdReused,
  ]),
);

const encodeRefusal = Schema.encodeUnknownEffect(Refusal);

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const isRefusal = Schema.is(Refusal);

const encodeProgress = Schema.encodeEffect(Schema.toCodecJson(Progress));

const encodeState = Schema.encodeEffect(Schema.toCodecJson(Schema.NullOr(ClientOnboardingState)));

type Answer = { readonly ok: unknown } | { readonly refused: unknown };

const ada = { displayName: "Ada", countryCode: "MT" } as const;

const grace = { displayName: "Grace", countryCode: "GB" } as const;

const emailFor = (scenario: string, { runId }: ScenarioContext) => `onboarding-${scenario}-${runId}@example.com`;

const unreachable = (step: string) =>
  ScenarioStepFailed.make({
    step,
    status: null,
    guidance:
      "POST /api/onboarding/client did not come back as an Effect RPC answer. The gateway forwards it unchanged to the " +
      "Onboarding Worker over its Onboarding service binding (OnboardingForward in apps/backend/src/api/Forward.ts). " +
      "An empty 503 means that binding is missing or rejected the call. Any other answer means no route matched or the " +
      'request reached a different Worker. Search the gateway logs for "Forward failed" and the Onboarding Worker logs for this request.',
  });

const died = (step: string) =>
  ScenarioStepFailed.make({
    step,
    status: null,
    guidance:
      "The call died instead of answering a value or a declared error. A storage or Durable Object transport failure " +
      "in the Onboarding Worker reaches the client as a defect. Search the Onboarding Worker logs for this request.",
  });

const unencodable = (step: string) =>
  ScenarioStepFailed.make({
    step,
    status: null,
    guidance:
      "The test could not encode the answer with its own codec (Refusal, Progress or ClientOnboardingState in " +
      "apps/infra/test/onboarding.test.ts). Update the codec to the contract.",
  });

type ClientError = RpcClientError.RpcClientError | typeof Refusal.Type;

const answer = <A>(
  { currentStep }: ScenarioContext,
  step: string,
  call: Effect.Effect<A, ClientError>,
  encode: (value: A) => Effect.Effect<unknown, Schema.SchemaError>,
) =>
  Ref.set(currentStep, step).pipe(
    Effect.andThen(call),
    Effect.flatMap((value) => Effect.mapError(encode(value), () => unencodable(step))),
    Effect.map((ok): Answer => ({ ok })),
    // Refusals first: `unreachable` is a ScenarioStepFailed, which a later broad catch would encode as a refusal.
    Effect.catchIf(isRefusal, (refusal) =>
      encodeRefusal(refusal).pipe(
        Effect.mapBoth({ onFailure: () => unencodable(step), onSuccess: (refused): Answer => ({ refused }) }),
      ),
    ),
    Effect.catchTag("RpcClientError", () => Effect.fail(unreachable(step))),
    Effect.catchDefect(() => Effect.fail(died(step))),
  );

const command = <E extends ClientError>(
  context: ScenarioContext,
  step: string,
  call: Effect.Effect<{ readonly reply: Progress; readonly stream: string }, E>,
) =>
  answer(context, step, call, ({ reply, stream }) =>
    Effect.map(encodeProgress(reply), (encoded) => ({ reply: encoded, stream })),
  );

const read = <E extends ClientError>(
  context: ScenarioContext,
  step: string,
  call: Effect.Effect<ClientOnboardingState | null, E>,
) => answer(context, step, call, encodeState);

type Receipt = { readonly stream: string; readonly version: number };

const sent = Effect.fnUntraced(function* <E extends ClientError>(
  context: ScenarioContext,
  step: string,
  call: Effect.Effect<{ readonly reply: Progress; readonly stream: string; readonly version: number }, E>,
) {
  const receipt = yield* Ref.make<Receipt | undefined>(undefined);

  const answered = yield* command(
    context,
    step,
    Effect.tap(call, ({ stream, version }) => Ref.set(receipt, { stream, version })),
  );

  const atLeast = yield* Ref.get(receipt);

  return { answered, atLeast };
});

const including = (atLeast: Receipt | undefined) => (atLeast === undefined ? {} : { atLeast });

// A deploy can briefly serve a placeholder script behind a fresh binding, so the first call retries transport
// failures (@alchemy.run/domain skills/alchemy-domain/references/hosting.md:74).
const onboardingFor = Effect.fnUntraced(function* (context: ScenarioContext, browser: Browser, userId: string) {
  const client = yield* openOnboarding(browser);
  const target = UserId.make(userId);

  yield* read(
    context,
    "reach the Onboarding Worker through the gateway",
    client.ClientProgress.get(target).pipe(
      Effect.retry({ while: Predicate.isTagged("RpcClientError"), schedule: Schedule.spaced("1 second"), times: 30 }),
    ),
  );

  return { client, target };
});

const completionPollBudget = 60;

const journey = Effect.fn("journey")(function* (context: ScenarioContext) {
  const { browser, userId } = yield* signUpVerified(context, emailFor("journey", context));
  const { client, target } = yield* onboardingFor(context, browser, userId);

  const fresh = yield* read(context, "read progress before any step", client.ClientProgress.get(target));
  const meBefore = yield* meAs(browser, "GET /api/me before onboarding");
  const started = yield* command(context, "start onboarding", client.StartOnboarding({ userId: target }));
  const profile = yield* command(context, "save the profile", client.SaveProfile({ userId: target, profile: ada }));
  const terms = yield* command(context, "accept the terms", client.AcceptTerms({ userId: target }));
  const termsAgain = yield* command(context, "accept the terms again", client.AcceptTerms({ userId: target }));
  const submitted = yield* command(context, "submit", client.Submit({ userId: target }));

  const settled = yield* read(
    context,
    "read progress until the account write completes it",
    client.ClientProgress.get(target).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("1 second"),
        until: Predicate.isTagged("Completed"),
        times: completionPollBudget,
      }),
    ),
  );

  const meAfter = yield* meAs(browser, "GET /api/me after completing");
  const submittedAgain = yield* command(context, "submit again", client.Submit({ userId: target }));

  return {
    userId,
    fresh,
    meBefore,
    started,
    profile,
    terms,
    termsAgain,
    submitted,
    settled,
    meAfter,
    submittedAgain,
  };
}, Effect.scoped);

const resume = Effect.fn("resume")(function* (context: ScenarioContext) {
  const email = emailFor("resume", context);
  const laptop = yield* signUpVerified(context, email);
  const onLaptop = yield* onboardingFor(context, laptop.browser, laptop.userId);

  yield* command(
    context,
    "save the profile on the laptop",
    onLaptop.client.SaveProfile({ userId: onLaptop.target, profile: ada }),
  );

  const { answered: accepted, atLeast: acceptedAt } = yield* sent(
    context,
    "accept the terms on the laptop",
    onLaptop.client.AcceptTerms({ userId: onLaptop.target }),
  );

  const phone = yield* openBrowser(context);
  const phoneSignIn = yield* signIn(phone, "sign in on the phone", { email, password });
  const onPhone = yield* onboardingFor(context, phone, laptop.userId);

  const resumed = yield* read(
    context,
    "read progress on the phone",
    onPhone.client.ClientProgress.get(onPhone.target, including(acceptedAt)),
  );

  return {
    userId: laptop.userId,
    accepted,
    phoneSignIn: { status: phoneSignIn.status, sessionCookieSet: phoneSignIn.setCookies.includes(sessionCookie) },
    resumed,
  };
}, Effect.scoped);

const outOfOrder = Effect.fn("outOfOrder")(function* (context: ScenarioContext) {
  const { browser, userId } = yield* signUpVerified(context, emailFor("order", context));
  const { client, target } = yield* onboardingFor(context, browser, userId);

  const { atLeast: savedAt } = yield* sent(
    context,
    "save the profile",
    client.SaveProfile({ userId: target, profile: ada }),
  );

  const early = yield* command(context, "submit before accepting the terms", client.Submit({ userId: target }));

  const after = yield* read(
    context,
    "read progress after the refused submit",
    client.ClientProgress.get(target, including(savedAt)),
  );

  return { early, after };
}, Effect.scoped);

const crossUser = Effect.fn("crossUser")(function* (context: ScenarioContext) {
  const owner = yield* signUpVerified(context, emailFor("owner", context));
  const other = yield* signUpVerified(context, emailFor("other", context));
  const asOwner = yield* onboardingFor(context, owner.browser, owner.userId);
  const asOther = yield* onboardingFor(context, other.browser, other.userId);

  const { answered: ownerSaved, atLeast: ownerSavedAt } = yield* sent(
    context,
    "save the owner's profile",
    asOwner.client.SaveProfile({ userId: asOwner.target, profile: ada }),
  );

  const otherRead = yield* read(
    context,
    "read the owner's progress as another client",
    asOther.client.ClientProgress.get(asOwner.target),
  );

  const otherSaved = yield* command(
    context,
    "save a profile to the owner's workflow as another client",
    asOther.client.SaveProfile({ userId: asOwner.target, profile: grace }),
  );

  const ownerAfter = yield* read(
    context,
    "read the owner's progress afterwards",
    asOwner.client.ClientProgress.get(asOwner.target, including(ownerSavedAt)),
  );

  return { ownerId: owner.userId, ownerSaved, otherRead, otherSaved, ownerAfter };
}, Effect.scoped);

const clientCommandId = Effect.fn("clientCommandId")(function* (context: ScenarioContext) {
  const owner = yield* signUpVerified(context, emailFor("command-id-owner", context));
  const other = yield* signUpVerified(context, emailFor("command-id-other", context));
  const asOwner = yield* onboardingFor(context, owner.browser, owner.userId);
  const asOther = yield* onboardingFor(context, other.browser, other.userId);
  const target = asOwner.target;
  const ownersId = yield* makeClientCommandId(target);

  const { answered: own, atLeast: ownAt } = yield* sent(
    context,
    "save the profile under the owner's own command id",
    asOwner.client.SaveProfile({ userId: target, profile: ada }, { commandId: ownersId }),
  );

  const resent = yield* command(
    context,
    "resend under the owner's command id with the same profile",
    asOwner.client.SaveProfile({ userId: target, profile: ada }, { commandId: ownersId }),
  );

  const reused = yield* command(
    context,
    "resend under the owner's command id with another profile",
    asOwner.client.SaveProfile({ userId: target, profile: grace }, { commandId: ownersId }),
  );

  const replayed = yield* command(
    context,
    "replay the owner's command id as another client",
    asOther.client.SaveProfile({ userId: target, profile: grace }, { commandId: ownersId }),
  );

  const scheduled = yield* command(
    context,
    "send under the id of the owner's scheduled churn",
    asOwner.client.StopReminders({ userId: target }, { commandId: "churn:1" }),
  );

  const after = yield* read(
    context,
    "read progress after the refused commands",
    asOwner.client.ClientProgress.get(target, including(ownAt)),
  );

  return { ownerId: owner.userId, ownersId, own, resent, reused, replayed, scheduled, after };
}, Effect.scoped);

const anonymous = Effect.fn("anonymous")(function* (context: ScenarioContext, onboardingUrl: string | undefined) {
  const browser = yield* openBrowser(context);
  const { client, target } = yield* onboardingFor(context, browser, "u-anonymous");

  const progress = yield* read(context, "read progress without a session", client.ClientProgress.get(target));

  const profile = yield* command(
    context,
    "save a profile without a session",
    client.SaveProfile({ userId: target, profile: ada }),
  );

  const terms = yield* command(context, "accept the terms without a session", client.AcceptTerms({ userId: target }));
  const submitted = yield* command(context, "submit without a session", client.Submit({ userId: target }));

  return { progress, profile, terms, submitted, onboardingUrl: onboardingUrl ?? null };
}, Effect.scoped);

const unexpectedState = (step: string, tag: string) =>
  ScenarioStepFailed.make({
    step,
    status: null,
    guidance:
      `The workflow was ${tag} here. The scenario's earlier steps decide the state, so an earlier command was ` +
      "refused or recorded something else; the assertions on the other scenarios show which.",
  });

const stateAs = <Tag extends ClientOnboardingState["_tag"], E extends ClientError>(
  { currentStep }: ScenarioContext,
  step: string,
  tag: Tag,
  call: Effect.Effect<ClientOnboardingState | null, E>,
) =>
  Ref.set(currentStep, step).pipe(
    Effect.andThen(call),
    Effect.mapError((error) =>
      Predicate.isTagged(error, "RpcClientError") ? unreachable(step) : unexpectedState(step, error._tag),
    ),
    Effect.catchDefect(() => Effect.fail(died(step))),
    Effect.filterOrFail(
      (state): state is Types.ExtractTag<ClientOnboardingState, Tag> => state?._tag === tag,
      (state) => unexpectedState(step, state?._tag ?? "absent"),
    ),
  );

const churnPollBudget = 150;

const untilChurned = <E extends ClientError>(get: Effect.Effect<ClientOnboardingState | null, E>) =>
  get.pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: Predicate.isTagged("Churned"),
      times: churnPollBudget,
    }),
  );

const secondsAfter = (anchor: DateTime.Utc, at: DateTime.Utc) => Duration.toSeconds(DateTime.distance(anchor, at));

const viewReminders = (anchor: DateTime.Utc, recorded: ReadonlyArray<RecordedReminder>) =>
  Array.map(recorded, ({ to, subject, recordedAt }) => ({
    to,
    subject,
    secondsAfter: secondsAfter(anchor, recordedAt),
  }));

const viewRecipients = (
  recorded: ReadonlyArray<RecordedReminder>,
): ReadonlyArray<{ readonly to: string; readonly subject: string }> =>
  Array.map(recorded, ({ to, subject }) => ({ to, subject }));

const remindersAndChurn = Effect.fn("remindersAndChurn")(function* (
  context: ScenarioContext,
  reminders: Cloudflare.KV.ReadNamespaceClient,
) {
  const email = emailFor("reminders", context);
  const { browser, userId } = yield* signUpVerified(context, email);
  const { client, target } = yield* onboardingFor(context, browser, userId);
  const get = (atLeast?: Receipt) => client.ClientProgress.get(target, including(atLeast));

  const { atLeast: startedAt } = yield* sent(context, "start onboarding", client.StartOnboarding({ userId: target }));

  const started = yield* stateAs(context, "read the started workflow", "NeedsProfile", get(startedAt));

  const scheduled = yield* awaitRecordedReminders(context, reminders, email, 3);
  const churned = yield* stateAs(context, "read progress until the workflow churns", "Churned", untilChurned(get()));

  const beforeResume = yield* awaitRecordedReminders(context, reminders, email, 0);

  const { answered: resumed, atLeast: resumedAt } = yield* sent(
    context,
    "start onboarding again after churning",
    client.StartOnboarding({ userId: target }),
  );

  const afterResume = yield* stateAs(context, "read the resumed workflow", "NeedsProfile", get(resumedAt));

  const afterResumeRecorded = yield* awaitRecordedReminders(context, reminders, email, 4);

  return {
    email,
    userId,
    scheduled: viewReminders(started.startedAt, scheduled),
    churned: {
      secondsAfterStart: secondsAfter(started.startedAt, churned.churnedAt),
      resume: { state: churned.resume._tag, generation: churned.resume.generation },
    },
    recordedBeforeResume: beforeResume.length,
    resumed,
    generations: { started: started.generation, resumed: afterResume.generation },
    afterResume: viewReminders(churned.churnedAt, afterResumeRecorded.slice(3, 4)),
  };
}, Effect.scoped);

const reminderSettleTime = "30 seconds";

const stopReminders = Effect.fn("stopReminders")(function* (
  context: ScenarioContext,
  reminders: Cloudflare.KV.ReadNamespaceClient,
) {
  const email = emailFor("stop", context);
  const { browser, userId } = yield* signUpVerified(context, email);
  const { client, target } = yield* onboardingFor(context, browser, userId);
  const get = (atLeast?: Receipt) => client.ClientProgress.get(target, including(atLeast));

  const { atLeast: startedAt } = yield* sent(context, "start onboarding", client.StartOnboarding({ userId: target }));

  const started = yield* stateAs(context, "read the started workflow", "NeedsProfile", get(startedAt));

  const first = yield* awaitRecordedReminders(context, reminders, email, 1);

  const { answered: stopped, atLeast: stoppedAt } = yield* sent(
    context,
    "stop reminders after the first",
    client.StopReminders({ userId: target }),
  );

  const afterStop = yield* stateAs(
    context,
    "read the workflow after stopping reminders",
    "NeedsProfile",
    get(stoppedAt),
  );

  const churned = yield* stateAs(context, "read progress until the workflow churns", "Churned", untilChurned(get()));

  yield* Ref.set(context.currentStep, "wait for any late reminder to reach the recorder");
  yield* Effect.sleep(reminderSettleTime);

  const recorded = yield* awaitRecordedReminders(context, reminders, email, 1);

  return {
    email,
    userId,
    first: viewReminders(started.startedAt, first),
    stopped,
    afterStop: { state: afterStop._tag, reminders: afterStop.reminders },
    churned: {
      secondsAfterStart: secondsAfter(started.startedAt, churned.churnedAt),
      resume: { state: churned.resume._tag, reminders: churned.resume.reminders },
    },
    recorded: viewReminders(started.startedAt, recorded),
  };
}, Effect.scoped);

const activityDelay = "8 seconds";

const reminderVisibilityWindow = "30 seconds";

const activityResetsClock = Effect.fn("activityResetsClock")(function* (
  context: ScenarioContext,
  reminders: Cloudflare.KV.ReadNamespaceClient,
) {
  const email = emailFor("activity", context);
  const { browser, userId } = yield* signUpVerified(context, email);
  const { client, target } = yield* onboardingFor(context, browser, userId);
  const get = (atLeast?: Receipt) => client.ClientProgress.get(target, including(atLeast));

  const { atLeast: startedAt } = yield* sent(context, "start onboarding", client.StartOnboarding({ userId: target }));

  const started = yield* stateAs(context, "read the started workflow", "NeedsProfile", get(startedAt));

  yield* Ref.set(context.currentStep, `wait ${activityDelay} before saving the profile`);
  yield* Effect.sleep(activityDelay);

  const { answered: saved, atLeast: savedAt } = yield* sent(
    context,
    "save the profile before the first reminder",
    client.SaveProfile({ userId: target, profile: ada }),
  );

  const afterSave = yield* stateAs(context, "read the workflow after saving the profile", "NeedsTerms", get(savedAt));

  yield* awaitRecordedReminders(context, reminders, email, 1);

  yield* Ref.set(
    context.currentStep,
    `wait ${reminderVisibilityWindow} for any other reminder record to become visible`,
  );
  yield* Effect.sleep(reminderVisibilityWindow);

  const recorded: ReadonlyArray<RecordedReminder> = yield* awaitRecordedReminders(context, reminders, email, 1);

  const savedNoEarlierThan = DateTime.addDuration(started.startedAt, activityDelay);

  return {
    email,
    userId,
    saved,
    generations: { started: started.generation, saved: afterSave.generation },
    remindersDue: Array.map(recorded, ({ subject, recordedAt }) => ({
      subject,
      secondsAfterSave: secondsAfter(savedNoEarlierThan, recordedAt),
    })),
    recorded: viewRecipients(recorded),
  };
}, Effect.scoped);

const promoteToSuperadmin = Effect.fn("promoteToSuperadmin")(function* (
  context: ScenarioContext,
  connectionUrl: Redacted.Redacted,
  userId: string,
) {
  const step = "promote the user to superadmin over the AuthRuntimeRestricted role";

  yield* Ref.set(context.currentStep, step);

  const failed = (guidance: string) => ScenarioStepFailed.make({ step, status: null, guidance });

  const pool = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new Pg.Pool({
          connectionString: Redacted.value(connectionUrl),
          connectionTimeoutMillis: 10_000,
          query_timeout: 10_000,
          statement_timeout: 5_000,
        }),
    ),
    (opened) => Effect.promise(() => opened.end()),
  );

  const db = drizzle({ client: pool });

  yield* Effect.tryPromise({
    try: () => db.update(user).set({ role: "superadmin" }).where(eq(user.id, userId)).returning({ id: user.id }),
    catch: () =>
      failed(
        "Updating the user's role on the test branch failed. Check that the branch is reachable and accepts the " +
          "AuthRuntimeRestricted role's connection (apps/backend/src/auth/AuthHyperdrive.ts), then run test:deployed again.",
      ),
  }).pipe(
    Effect.filterOrFail(
      (promoted) => promoted.length === 1,
      (promoted) =>
        failed(
          `The role update matched ${promoted.length} users instead of the one that just signed up. ` +
            "Check that the stack's AuthRuntimeRestricted role connects to the same branch as the auth Worker's Hyperdrive.",
        ),
    ),
  );
}, Effect.scoped);

const superadmin = Effect.fn("superadmin")(function* (context: ScenarioContext, connectionUrl: Redacted.Redacted) {
  const { browser, userId } = yield* signUpVerified(context, emailFor("superadmin", context));

  yield* promoteToSuperadmin(context, connectionUrl, userId);

  const me = yield* meAs(browser, "GET /api/me as the superadmin");
  const { client, target } = yield* onboardingFor(context, browser, userId);
  const progress = yield* read(context, "read progress as the superadmin", client.ClientProgress.get(target));
  const submitted = yield* command(context, "submit as the superadmin", client.Submit({ userId: target }));

  const statusWrite = yield* browser.post("set status through the admin API", "/api/auth/admin/update-user", {
    userId,
    data: { status: "onboarded" },
  });

  const nameWrite = yield* browser.post("set the name through the admin API", "/api/auth/admin/update-user", {
    userId,
    data: { name: "Onboarding superadmin" },
  });

  const meAfter = yield* meAs(browser, "GET /api/me after the admin writes");

  return {
    userId,
    me,
    progress,
    submitted,
    statusWrite: authError(statusWrite),
    nameWrite: { status: nameWrite.status },
    meAfter,
  };
}, Effect.scoped);

const runScenarios = (
  run: RunContext,
  reminders: Cloudflare.KV.ReadNamespaceClient,
  onboardingUrl: string | undefined,
  authRoleConnectionUrl: Redacted.Redacted,
) =>
  Effect.all(
    {
      journey: runScenario(run, journey),
      resume: runScenario(run, resume),
      outOfOrder: runScenario(run, outOfOrder),
      crossUser: runScenario(run, crossUser),
      clientCommandId: runScenario(run, clientCommandId),
      anonymous: runScenario(run, (context) => anonymous(context, onboardingUrl)),
      superadmin: runScenario(run, (context) => superadmin(context, authRoleConnectionUrl)),
      remindersAndChurn: runScenario(run, (context) => remindersAndChurn(context, reminders), "420 seconds"),
      stopReminders: runScenario(run, (context) => stopReminders(context, reminders), "360 seconds"),
      activityResetsClock: runScenario(run, (context) => activityResetsClock(context, reminders)),
    },
    { concurrency: "unbounded" },
  ).pipe(
    Effect.withTracerEnabled(false),
    Effect.provideService(Logger.CurrentLoggers, new Set([Logger.defaultLogger])),
  );

const OnboardingScenarios = Alchemy.Action(
  "OnboardingScenarios",
  Effect.gen(function* () {
    const records = yield* Cloudflare.KV.ReadNamespace(MailRecords);
    const reminders = yield* Cloudflare.KV.ReadNamespace(ReminderRecords);
    const httpClient = yield* HttpClient.HttpClient;

    return Effect.fnUntraced(
      function* (input: {
        readonly apiUrl: string | undefined;
        readonly onboardingUrl: string | undefined;
        readonly authRoleConnectionUrl: Redacted.Redacted;
        readonly deployedWorkers: Readonly<Record<"api" | "auth" | "onboarding", string>>;
        readonly runId: string;
      }) {
        if (input.apiUrl === undefined) {
          return yield* GatewayWithoutUrl.make({
            message:
              "The test stack deployed the gateway Worker without a URL, so no scenario can send requests. " +
              "Check that apps/backend/src/api/worker.ts keeps the workers.dev URL enabled.",
          });
        }

        const origin = new URL(input.apiUrl).origin;

        const outcomes = yield* runScenarios(
          { origin, runId: input.runId, records },
          reminders,
          input.onboardingUrl,
          input.authRoleConnectionUrl,
        );

        return { origin, outcomes };
      },
      // oxlint-disable-next-line anti-slop/no-reprovide-ambient-service -- Alchemy Action init capture: the init yields HttpClient once, and Alchemy stores the returned runner and runs it later at apply time (registerAction in alchemy/src/Action.ts), outside the services provided around this init
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the Action init is a deploy-time entry point; Alchemy documents providing ReadNamespaceLocal on the init so the reader uses the deploying profile's credentials.
  }).pipe(Effect.provide(Cloudflare.KV.ReadNamespaceLocal)),
);

const Stack = Alchemy.Stack(
  onboardingTest.name,
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const { authDatabase, auth, onboarding, api } = yield* composeTestStack();
    const secureRandom = yield* SecureRandom.SecureRandom;
    const runId = yield* secureRandom.uuidV4();

    const scenarios = yield* OnboardingScenarios({
      apiUrl: api.url,
      onboardingUrl: onboarding.url,
      authRoleConnectionUrl: authDatabase.role.connectionUrl,
      // An Action waits only for the Workers its input names, and the gateway deploys against the auth Worker's
      // placeholder script.
      deployedWorkers: { api: api.workerName, auth: auth.workerName, onboarding: onboarding.workerName },
      runId,
    });

    return { scenarios };
  }),
);

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Cloudflare.state(),
  stage: onboardingTest.stage,
});

const stackHookTimeout = { timeout: 1_800_000 };

const observationTimeout = { timeout: 10_000 };

const stack = beforeAll(deploy(Stack), stackHookTimeout);

afterAll(destroyUnlessKept(destroy(Stack)), stackHookTimeout);

const scenarios = Effect.map(stack, (outputs) => outputs.scenarios);

const decodeReplyTimes = Schema.decodeUnknownOption(
  Schema.Struct({
    ok: Schema.Struct({
      reply: Schema.Struct({
        termsAcceptedAt: Schema.optionalKey(Schema.String),
        submittedAt: Schema.optionalKey(Schema.String),
      }),
    }),
  }),
);

const decodeCompletedAt = Schema.decodeUnknownOption(
  Schema.Struct({ ok: Schema.Struct({ completedAt: Schema.String }) }),
);

const recordedAt = (observation: Answer, field: "termsAcceptedAt" | "submittedAt", missing: string): string =>
  Option.getOrElse(
    Option.flatMapNullishOr(decodeReplyTimes(observation), ({ ok }) => ok.reply[field]),
    () => assert.fail(missing),
  );

const refusedWith = Effect.fnUntraced(function* (error: typeof Refusal.Type) {
  const refused = yield* encodeRefusal(error).pipe(Effect.orDie);

  return { refused };
});

test(
  "a Domain call through the gateway reaches the client's aggregate on the Onboarding Worker",
  Effect.gen(function* () {
    const { outcomes } = yield* scenarios;
    const { userId, fresh, started, profile } = observed("journey", outcomes.journey);

    assert.deepStrictEqual(
      { fresh, started, profile },
      {
        fresh: { ok: null },
        started: { ok: { reply: { state: "in-progress", next: ["profile"] }, stream: `ClientOnboarding/${userId}` } },
        profile: {
          ok: {
            reply: { state: "in-progress", profile: ada, next: ["profile", "terms"] },
            stream: `ClientOnboarding/${userId}`,
          },
        },
      },
      "The gateway answered, but not from this client's ClientOnboarding aggregate. OnboardingForward must forward " +
        "to the Onboarding Worker (apps/backend/src/api/Forward.ts), and the Onboarding Worker must host the model " +
        "(apps/backend/src/onboarding/worker.ts).",
    );
  }),
  observationTimeout,
);

test(
  "a fresh client completes onboarding through the account write, repeats change nothing, and /api/me turns onboarded",
  Effect.gen(function* () {
    const { outcomes } = yield* scenarios;
    const scenario = observed("journey", outcomes.journey);
    const stream = `ClientOnboarding/${scenario.userId}`;

    assert.deepStrictEqual(scenario.meBefore, {
      status: 200,
      body: { userId: scenario.userId, role: "client", status: "created" },
    });

    const termsAcceptedAt = recordedAt(
      scenario.terms,
      "termsAcceptedAt",
      "Accepting the terms did not record termsAcceptedAt.",
    );

    assert.deepStrictEqual(scenario.terms, {
      ok: { reply: { state: "in-progress", profile: ada, termsAcceptedAt, next: ["profile", "submit"] }, stream },
    });
    assert.deepStrictEqual(
      scenario.termsAgain,
      scenario.terms,
      "Accepting the terms a second time changed the progress. AcceptTerms in ReadyToSubmit must decide no events " +
        "(packages/onboarding/src/Client/ClientOnboarding.aggregate.ts).",
    );

    const submittedAt = recordedAt(scenario.submitted, "submittedAt", "Submitting did not record submittedAt.");

    assert.deepStrictEqual(
      scenario.submitted,
      {
        ok: {
          reply: {
            state: "finishing",
            profile: ada,
            termsAcceptedAt,
            submittedAt,
            accountWrite: "pending",
            next: ["submit"],
          },
          stream,
        },
      },
      "Submit must reply finishing and leave the account write to the AccountWrite policy.",
    );

    const completedAt = Option.getOrElse(
      Option.map(decodeCompletedAt(scenario.settled), ({ ok }) => ok.completedAt),
      () => "missing",
    );

    assert.deepStrictEqual(
      scenario.settled,
      // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the encoded wire value of the completed state; nothing is constructed from it.
      { ok: { _tag: "Completed", profile: ada, termsAcceptedAt, submittedAt, completedAt } },
      `The workflow was not Completed ${completionPollBudget} seconds after Submit. The AccountWrite policy calls ` +
        "MarkOnboarded on the auth Worker over the Onboarding Worker's Auth service binding, then sends " +
        "CompleteOnboarding. Search the onboarding Worker logs for Account update failed and Durable Object alarm " +
        "callback failed, and the auth Worker logs for Account write refused; check that composeAuth binds " +
        "ACCOUNT_WRITE_KEY to both Workers.",
    );
    assert.deepStrictEqual(
      scenario.meAfter,
      { status: 200, body: { userId: scenario.userId, role: "client", status: "onboarded" } },
      "GET /api/me does not show onboarded after the workflow completed. The policy completes the workflow only after " +
        "MarkOnboarded succeeds, so the write landed on a different row or loadActor does not read status.",
    );
    assert.deepStrictEqual(
      scenario.submittedAgain,
      { ok: { reply: { state: "completed", profile: ada, termsAcceptedAt, submittedAt, next: [] }, stream } },
      "Submitting after completion must decide no events and reply completed.",
    );
  }),
  observationTimeout,
);

test(
  "a second session for the same client resumes the same workflow",
  Effect.gen(function* () {
    const { outcomes } = yield* scenarios;
    const { userId, accepted, phoneSignIn, resumed } = observed("resume", outcomes.resume);

    const termsAcceptedAt = recordedAt(
      accepted,
      "termsAcceptedAt",
      "Accepting the terms on the laptop did not record termsAcceptedAt.",
    );

    assert.deepStrictEqual(accepted, {
      ok: {
        reply: { state: "in-progress", profile: ada, termsAcceptedAt, next: ["profile", "submit"] },
        stream: `ClientOnboarding/${userId}`,
      },
    });
    assert.deepStrictEqual(phoneSignIn, { status: 200, sessionCookieSet: true });
    assert.deepStrictEqual(
      resumed,
      // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the encoded wire value of the saved state; nothing is constructed from it.
      { ok: { _tag: "ReadyToSubmit", profile: ada, termsAcceptedAt, generation: 2, reminders: "active" } },
      "The phone's session read different progress from the laptop's. Both target the same userId, so they must " +
        "reach the same ClientOnboarding object.",
    );
  }),
  observationTimeout,
);

test(
  "submitting before accepting the terms is refused with StepNotAllowed and the current progress",
  Effect.gen(function* () {
    const { outcomes } = yield* scenarios;
    const { early, after } = observed("outOfOrder", outcomes.outOfOrder);

    assert.deepStrictEqual(early, {
      refused: {
        // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the encoded wire value of the refusal; nothing is constructed from it.
        _tag: "StepNotAllowed",
        step: "submit",
        progress: { state: "in-progress", profile: ada, next: ["profile", "terms"] },
      },
    });
    assert.deepStrictEqual(
      after,
      // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the encoded wire value of the saved state; nothing is constructed from it.
      { ok: { _tag: "NeedsTerms", profile: ada, generation: 1, reminders: "active" } },
      "The refused submit changed the saved state.",
    );
  }),
  observationTimeout,
);

test(
  "a client cannot read or change another user's workflow",
  Effect.gen(function* () {
    const { outcomes } = yield* scenarios;
    const { ownerId, ownerSaved, otherRead, otherSaved, ownerAfter } = observed("crossUser", outcomes.crossUser);

    const forbidden = yield* refusedWith(OnboardingForbidden.make({}));

    assert.deepStrictEqual(
      { otherRead, otherSaved },
      { otherRead: forbidden, otherSaved: forbidden },
      "Another client reached the owner's workflow. ownWorkflow must refuse any actor whose userId is not the " +
        "target (packages/onboarding/src/Client/ownWorkflow.ts).",
    );
    assert.deepStrictEqual(ownerSaved, {
      ok: {
        reply: { state: "in-progress", profile: ada, next: ["profile", "terms"] },
        stream: `ClientOnboarding/${ownerId}`,
      },
    });
    assert.deepStrictEqual(
      ownerAfter,
      // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the encoded wire value of the saved state; nothing is constructed from it.
      { ok: { _tag: "NeedsTerms", profile: ada, generation: 1, reminders: "active" } },
      "Another client's refused command changed the owner's workflow.",
    );
  }),
  observationTimeout,
);

test(
  "a client's own command id resends its first reply, and another client's replay or a scheduled id is refused",
  Effect.gen(function* () {
    const { outcomes } = yield* scenarios;

    const { ownerId, ownersId, own, resent, reused, replayed, scheduled, after } = observed(
      "clientCommandId",
      outcomes.clientCommandId,
    );

    const firstReply = {
      ok: {
        reply: { state: "in-progress", profile: ada, next: ["profile", "terms"] },
        stream: `ClientOnboarding/${ownerId}`,
      },
    };

    assert.deepStrictEqual(
      { own, resent },
      { own: firstReply, resent: firstReply },
      "A resend under the owner's own command id did not return the first reply. The aggregate stores a receipt per " +
        "commandId (@alchemy.run/domain/src/DurableObjects.ts:1614-1618), and Session must let a ClientCommandId the " +
        "actor owns through (apps/backend/src/onboarding/Session.ts).",
    );
    const reusedRefusal = yield* refusedWith(Domain.CommandIdReused.make({ commandId: ownersId }));

    assert.deepStrictEqual(
      reused,
      reusedRefusal,
      "A resend under the owner's command id with another profile was not refused. Since beta.88 the aggregate keeps " +
        "a fingerprint of a command sent under a named id and refuses another input under it " +
        "(@alchemy.run/domain/src/Command.ts:89-96).",
    );
    const refused = yield* refusedWith(ClientCommandIdRefused.make({}));

    assert.deepStrictEqual(
      { replayed, scheduled },
      { replayed: refused, scheduled: refused },
      "A command id the actor does not own was not refused. Session must refuse it " +
        "(apps/backend/src/onboarding/Session.ts); otherwise a replay returns another user's receipt.",
    );
    assert.deepStrictEqual(
      after,
      // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the encoded wire value of the saved state; nothing is constructed from it.
      { ok: { _tag: "NeedsTerms", profile: ada, generation: 1, reminders: "active" } },
      "A resent or refused command changed the workflow.",
    );
  }),
  observationTimeout,
);

test(
  "every onboarding call is Unauthorized without a session, and the Onboarding Worker has no URL",
  Effect.gen(function* () {
    const { outcomes } = yield* scenarios;
    const { onboardingUrl, ...answers } = observed("anonymous", outcomes.anonymous);
    const unauthorized = yield* refusedWith(Unauthorized.make({}));

    assert.deepStrictEqual(answers, {
      progress: unauthorized,
      profile: unauthorized,
      terms: unauthorized,
      submitted: unauthorized,
    });
    assert.strictEqual(
      onboardingUrl,
      null,
      "The Onboarding Worker has a public URL. It must be reachable only through the gateway's service binding; " +
        "check that apps/backend/src/onboarding/worker.ts still sets workersDev: false and declares no domain or routes.",
    );
  }),
  observationTimeout,
);

test(
  "a superadmin is forbidden from client onboarding and cannot set status through the admin API",
  Effect.gen(function* () {
    const { outcomes } = yield* scenarios;
    const scenario = observed("superadmin", outcomes.superadmin);
    const created = { status: 200, body: { userId: scenario.userId, role: "superadmin", status: "created" } };
    const forbidden = yield* refusedWith(OnboardingForbidden.make({}));

    assert.deepStrictEqual(scenario.me, created, "The role update did not reach the session's user row.");
    assert.deepStrictEqual(
      { progress: scenario.progress, submitted: scenario.submitted },
      {
        progress: forbidden,
        submitted: forbidden,
      },
    );
    assert.deepStrictEqual(
      scenario.statusWrite,
      { status: 404, error: null },
      "A superadmin reached /admin/update-user over HTTP. Check publicAuthRoutes in " +
        "apps/backend/src/auth/PublicAuthRoutes.ts, which closes every admin route.",
    );
    assert.deepStrictEqual(
      scenario.nameWrite,
      { status: 404 },
      "A superadmin updated a name through /admin/update-user over HTTP. Check publicAuthRoutes in " +
        "apps/backend/src/auth/PublicAuthRoutes.ts.",
    );
    assert.deepStrictEqual(scenario.meAfter, created);
  }),
  observationTimeout,
);

const reminderSubjects = {
  "12h": "Finish setting up your Pourover account",
  "1w": "Your Pourover account is almost ready",
  "1m": "Last reminder: finish your Pourover account",
} as const;

const churnAfter = reminderOffsets["1m"] + reminderOffsets.churnGrace;

type ReminderView = { readonly to: string; readonly subject: string; readonly secondsAfter: number };

const notBefore = (recorded: ReadonlyArray<ReminderView>, offsets: ReadonlyArray<number>) =>
  Array.map(recorded, ({ to, subject, secondsAfter: elapsed }, index) => ({
    to,
    subject,
    notEarly: elapsed >= (offsets[index] ?? Number.POSITIVE_INFINITY),
  }));

const reminderMail = (to: string, stage: keyof typeof reminderSubjects) => ({
  to,
  subject: reminderSubjects[stage],
  notEarly: true,
});

const startedReply = (userId: string) => ({
  ok: { reply: { state: "in-progress", next: ["profile"] }, stream: `ClientOnboarding/${userId}` },
});

const timersFrom =
  "The Reminders policy schedules RemindClient and ChurnClient at the activity event's time plus REMINDER_OFFSETS " +
  "(packages/onboarding/src/Client/Reminders.policy.ts), which composeTestStack binds to the recording Onboarding " +
  "Worker (apps/infra/test/composeTestStack.ts).";

test(
  "the 12 h, 1 w and 1 m reminders are recorded in order, churn follows the last, and a step afterwards resumes with new timers",
  Effect.gen(function* () {
    const { outcomes } = yield* scenarios;
    const scenario = observed("remindersAndChurn", outcomes.remindersAndChurn);
    const { email } = scenario;

    assert.deepStrictEqual(
      notBefore(scenario.scheduled, [reminderOffsets["12h"], reminderOffsets["1w"], reminderOffsets["1m"]]),
      [reminderMail(email, "12h"), reminderMail(email, "1w"), reminderMail(email, "1m")],
      `The recorded reminders differ from the three stages in order, each no earlier than its offset after the start. ${timersFrom}`,
    );
    assert.deepStrictEqual(
      { notEarly: scenario.churned.secondsAfterStart >= churnAfter, resume: scenario.churned.resume },
      { notEarly: true, resume: { state: "NeedsProfile", generation: scenario.generations.started } },
      `The workflow did not churn ${churnAfter} seconds or more after the start, keeping the state to resume. ${timersFrom}`,
    );
    assert.strictEqual(
      scenario.recordedBeforeResume,
      3,
      "A reminder was recorded after churn and before any step. ChurnClient's generation must end the old timers.",
    );
    assert.deepStrictEqual(scenario.resumed, startedReply(scenario.userId));
    assert.isAbove(
      scenario.generations.resumed,
      scenario.generations.started,
      "Resuming after churn did not start a new generation, so the old timers would still count.",
    );
    assert.deepStrictEqual(
      notBefore(scenario.afterResume, [reminderOffsets["12h"]]),
      [reminderMail(email, "12h")],
      `No new 12 h reminder followed the resume. OnboardingResumed must start new timers. ${timersFrom}`,
    );
  }),
  observationTimeout,
);

test(
  "StopReminders after the first reminder records no further reminder, and churn still lands",
  Effect.gen(function* () {
    const { outcomes } = yield* scenarios;
    const scenario = observed("stopReminders", outcomes.stopReminders);
    const { email } = scenario;

    assert.deepStrictEqual(notBefore(scenario.first, [reminderOffsets["12h"]]), [reminderMail(email, "12h")]);
    assert.deepStrictEqual(
      { stopped: scenario.stopped, afterStop: scenario.afterStop },
      { stopped: startedReply(scenario.userId), afterStop: { state: "NeedsProfile", reminders: "stopped" } },
    );
    assert.deepStrictEqual(
      notBefore(scenario.recorded, [reminderOffsets["12h"]]),
      [reminderMail(email, "12h")],
      `A reminder was recorded after StopReminders, or the first one is gone. RemindClient must record nothing once ` +
        `reminders are stopped (packages/onboarding/src/Client/ClientOnboarding.aggregate.ts). The test waited ` +
        `${reminderSettleTime} after churn, past both later reminders' times.`,
    );
    assert.deepStrictEqual(
      { notEarly: scenario.churned.secondsAfterStart >= churnAfter, resume: scenario.churned.resume },
      { notEarly: true, resume: { state: "NeedsProfile", reminders: "stopped" } },
      `Churn did not land on time after reminders were stopped. ChurnClient does not depend on reminders. ${timersFrom}`,
    );
  }),
  observationTimeout,
);

test(
  "a SaveProfile before the first reminder moves it to the save's time",
  Effect.gen(function* () {
    const { outcomes } = yield* scenarios;
    const scenario = observed("activityResetsClock", outcomes.activityResetsClock);

    assert.deepStrictEqual(scenario.saved, {
      ok: {
        reply: { state: "in-progress", profile: ada, next: ["profile", "terms"] },
        stream: `ClientOnboarding/${scenario.userId}`,
      },
    });
    assert.isAbove(
      scenario.generations.saved,
      scenario.generations.started,
      "Saving the profile did not start a new generation, so the start's timers would still count.",
    );

    const twelveHourReminders = Array.filter(
      scenario.remindersDue,
      ({ subject }) => subject === reminderSubjects["12h"],
    );

    const observedReminders = yield* Effect.orDie(encodeJson(scenario.remindersDue));
    const recordedReminders = yield* Effect.orDie(encodeJson(scenario.recorded));

    assert.deepStrictEqual(
      Array.map(twelveHourReminders, ({ subject, secondsAfterSave }) => ({
        subject,
        notEarly: secondsAfterSave >= reminderOffsets["12h"],
      })),
      [{ subject: reminderSubjects["12h"], notEarly: true }],
      `ReminderRecords, read ${reminderVisibilityWindow} after the first reminder reached it, does not hold ` +
        `exactly one 12 h reminder, or the 12 h one came less than ${reminderOffsets["12h"]} seconds after the earliest the save ` +
        "could commit. RemindClient must record nothing for the start's generation. A record carries no generation, " +
        `so a 12 h reminder of the start's generation that is mailed ${activityDelay} or more late passes this check. ` +
        `Observed: ${observedReminders}. ${timersFrom}`,
    );
    assert.deepStrictEqual(
      Array.filter(scenario.recorded, ({ subject }) => subject === reminderSubjects["12h"]),
      [{ to: scenario.email, subject: reminderSubjects["12h"] }],
      `${reminderVisibilityWindow} after the first reminder was recorded, ReminderRecords does not hold exactly one 12 h ` +
        `reminder for the client. Recorded: ${recordedReminders}.`,
    );
  }),
  observationTimeout,
);
