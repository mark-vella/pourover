import * as Alchemy from "alchemy";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import * as Array from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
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

import * as Providers from "../src/providers.ts";
import * as TestStack from "./composeTestStack.ts";
import * as Scenario from "./Scenario.ts";

type Refusal = typeof Refusal.Type;

const Refusal = Schema.Union([
  StepNotAllowed,
  OnboardingForbidden,
  Unauthorized,
  AuthenticationUnavailable,
  ClientCommandIdRefused,
  Domain.ConsistencyTimeout,
  Domain.CommandIdReused,
]).pipe(Schema.toCodecJson);

const encodeRefusal = Schema.encodeUnknownEffect(Refusal);

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const isRefusal = Schema.is(Refusal);

const encodeProgress = Schema.encodeEffect(Progress.pipe(Schema.toCodecJson));

const encodeState = Schema.encodeEffect(ClientOnboardingState.pipe(Schema.NullOr, Schema.toCodecJson));

type Answer = { readonly ok: unknown } | { readonly refused: unknown };

const ada = { displayName: "Ada", countryCode: "MT" } as const;

const grace = { displayName: "Grace", countryCode: "GB" } as const;

const emailFor = (scenario: string, context: Scenario.ScenarioContext) =>
  `onboarding-${scenario}-${context.runId}@example.com`;

const unreachable = (step: string) =>
  Scenario.ScenarioStepFailed.make({
    step,
    status: null,
    guidance:
      "POST /api/onboarding/client did not come back as an Effect RPC answer. The gateway forwards it unchanged to the " +
      "Onboarding Worker over its Onboarding service binding (OnboardingForward in apps/backend/src/api/Forward.ts). " +
      "An empty 503 means that binding is missing or rejected the call. Any other answer means no route matched or the " +
      'request reached a different Worker. Search the gateway logs for "Forward failed" and the Onboarding Worker logs for this request.',
  });

const died = (step: string) =>
  Scenario.ScenarioStepFailed.make({
    step,
    status: null,
    guidance:
      "The call died instead of answering a value or a declared error. A storage or Durable Object transport failure " +
      "in the Onboarding Worker reaches the client as a defect. Search the Onboarding Worker logs for this request.",
  });

const unencodable = (step: string) =>
  Scenario.ScenarioStepFailed.make({
    step,
    status: null,
    guidance:
      "The test could not encode the answer with its own codec (Refusal, Progress or ClientOnboardingState in " +
      "apps/infra/test/onboarding.test.ts). Update the codec to the contract.",
  });

type ClientError = RpcClientError.RpcClientError | Refusal;

const answer = Effect.fnUntraced(function* <A>(input: {
  readonly context: Scenario.ScenarioContext;
  readonly step: string;
  readonly call: Effect.Effect<A, ClientError>;
  readonly encode: (value: A) => Effect.Effect<unknown, Schema.SchemaError>;
}) {
  yield* Ref.set(input.context.currentStep, input.step);

  return yield* input.call.pipe(
    Effect.flatMap((value) => Effect.mapError(input.encode(value), () => unencodable(input.step))),
    Effect.map((ok): Answer => ({ ok })),
    // Refusals first: `unreachable` is a ScenarioStepFailed, which a later broad catch would encode as a refusal.
    Effect.catchIf(isRefusal, (refusal) =>
      encodeRefusal(refusal).pipe(
        Effect.mapBoth({ onFailure: () => unencodable(input.step), onSuccess: (refused): Answer => ({ refused }) }),
      ),
    ),
    Effect.catchTag("RpcClientError", () => Effect.fail(unreachable(input.step))),
    Effect.catchDefect(() => Effect.fail(died(input.step))),
  );
});

const command = (input: {
  readonly context: Scenario.ScenarioContext;
  readonly step: string;
  readonly call: Effect.Effect<{ readonly reply: Progress; readonly stream: string }, ClientError>;
}) =>
  answer({
    context: input.context,
    step: input.step,
    call: input.call,
    encode: (result) =>
      Effect.map(encodeProgress(result.reply), (encoded) => ({ reply: encoded, stream: result.stream })),
  });

const read = (input: {
  readonly context: Scenario.ScenarioContext;
  readonly step: string;
  readonly call: Effect.Effect<ClientOnboardingState | null, ClientError>;
}) => answer({ context: input.context, step: input.step, call: input.call, encode: encodeState });

type Receipt = { readonly stream: string; readonly version: number };

const sent = Effect.fnUntraced(function* (input: {
  readonly context: Scenario.ScenarioContext;
  readonly step: string;
  readonly call: Effect.Effect<
    { readonly reply: Progress; readonly stream: string; readonly version: number },
    ClientError
  >;
}) {
  const receipt = yield* Ref.make<Receipt | undefined>(undefined);

  const answered = yield* command({
    context: input.context,
    step: input.step,
    call: Effect.tap(input.call, (receiptValue) =>
      Ref.set(receipt, { stream: receiptValue.stream, version: receiptValue.version }),
    ),
  });

  const atLeast = yield* Ref.get(receipt);

  return { answered, atLeast };
});

const including = (atLeast: Receipt | undefined) => (atLeast === undefined ? {} : { atLeast });

// A deploy can briefly serve a placeholder script behind a fresh binding, so the first call retries transport
// failures (@alchemy.run/domain skills/alchemy-domain/references/hosting.md:74).
const onboardingFor = Effect.fnUntraced(function* (input: {
  readonly context: Scenario.ScenarioContext;
  readonly browser: Scenario.Browser;
  readonly userId: string;
}) {
  const client = yield* Scenario.openOnboarding(input.browser);
  const target = UserId.make(input.userId);

  yield* read({
    context: input.context,
    step: "reach the Onboarding Worker through the gateway",
    call: client.ClientProgress.get(target).pipe(
      Effect.retry({ while: Predicate.isTagged("RpcClientError"), schedule: Schedule.spaced("1 second"), times: 30 }),
    ),
  });

  return { client, target };
});

const completionPollBudget = 60;

const journey = Effect.fn("journey")(function* (context: Scenario.ScenarioContext) {
  const { browser, userId } = yield* Scenario.signUpVerified(context, emailFor("journey", context));
  const { client, target } = yield* onboardingFor({ context, browser, userId });

  const fresh = yield* read({
    context,
    step: "read progress before any step",
    call: client.ClientProgress.get(target),
  });

  const meBefore = yield* Scenario.meAs(browser, "GET /api/me before onboarding");

  const started = yield* command({
    context,
    step: "start onboarding",
    call: client.StartOnboarding({ userId: target }),
  });

  const profile = yield* command({
    context,
    step: "save the profile",
    call: client.SaveProfile({ userId: target, profile: ada }),
  });

  const terms = yield* command({
    context,
    step: "accept the terms",
    call: client.AcceptTerms({ userId: target }),
  });

  const termsAgain = yield* command({
    context,
    step: "accept the terms again",
    call: client.AcceptTerms({ userId: target }),
  });

  const submitted = yield* command({
    context,
    step: "submit",
    call: client.Submit({ userId: target }),
  });

  const settled = yield* read({
    context,
    step: "read progress until the account write completes it",
    call: client.ClientProgress.get(target).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("1 second"),
        until: Predicate.isTagged("Completed"),
        times: completionPollBudget,
      }),
    ),
  });

  const meAfter = yield* Scenario.meAs(browser, "GET /api/me after completing");

  const submittedAgain = yield* command({
    context,
    step: "submit again",
    call: client.Submit({ userId: target }),
  });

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

const resume = Effect.fn("resume")(function* (context: Scenario.ScenarioContext) {
  const email = emailFor("resume", context);
  const laptop = yield* Scenario.signUpVerified(context, email);
  const onLaptop = yield* onboardingFor({ context, browser: laptop.browser, userId: laptop.userId });

  yield* command({
    context,
    step: "save the profile on the laptop",
    call: onLaptop.client.SaveProfile({ userId: onLaptop.target, profile: ada }),
  });

  const acceptResult = yield* sent({
    context,
    step: "accept the terms on the laptop",
    call: onLaptop.client.AcceptTerms({ userId: onLaptop.target }),
  });

  const phone = yield* Scenario.openBrowser(context);
  const phoneSignIn = yield* Scenario.signIn(phone, "sign in on the phone", { email, password: Scenario.password });
  const onPhone = yield* onboardingFor({ context, browser: phone, userId: laptop.userId });

  const resumed = yield* read({
    context,
    step: "read progress on the phone",
    call: onPhone.client.ClientProgress.get(onPhone.target, including(acceptResult.atLeast)),
  });

  return {
    userId: laptop.userId,
    accepted: acceptResult.answered,
    phoneSignIn: {
      status: phoneSignIn.status,
      sessionCookieSet: phoneSignIn.setCookies.includes(Scenario.sessionCookie),
    },
    resumed,
  };
}, Effect.scoped);

const outOfOrder = Effect.fn("outOfOrder")(function* (context: Scenario.ScenarioContext) {
  const { browser, userId } = yield* Scenario.signUpVerified(context, emailFor("order", context));
  const { client, target } = yield* onboardingFor({ context, browser, userId });

  const saveResult = yield* sent({
    context,
    step: "save the profile",
    call: client.SaveProfile({ userId: target, profile: ada }),
  });

  const early = yield* command({
    context,
    step: "submit before accepting the terms",
    call: client.Submit({ userId: target }),
  });

  const after = yield* read({
    context,
    step: "read progress after the refused submit",
    call: client.ClientProgress.get(target, including(saveResult.atLeast)),
  });

  return { early, after };
}, Effect.scoped);

const crossUser = Effect.fn("crossUser")(function* (context: Scenario.ScenarioContext) {
  const owner = yield* Scenario.signUpVerified(context, emailFor("owner", context));
  const other = yield* Scenario.signUpVerified(context, emailFor("other", context));
  const asOwner = yield* onboardingFor({ context, browser: owner.browser, userId: owner.userId });
  const asOther = yield* onboardingFor({ context, browser: other.browser, userId: other.userId });

  const ownerSaveResult = yield* sent({
    context,
    step: "save the owner's profile",
    call: asOwner.client.SaveProfile({ userId: asOwner.target, profile: ada }),
  });

  const otherRead = yield* read({
    context,
    step: "read the owner's progress as another client",
    call: asOther.client.ClientProgress.get(asOwner.target),
  });

  const otherSaved = yield* command({
    context,
    step: "save a profile to the owner's workflow as another client",
    call: asOther.client.SaveProfile({ userId: asOwner.target, profile: grace }),
  });

  const ownerAfter = yield* read({
    context,
    step: "read the owner's progress afterwards",
    call: asOwner.client.ClientProgress.get(asOwner.target, including(ownerSaveResult.atLeast)),
  });

  return { ownerId: owner.userId, ownerSaved: ownerSaveResult.answered, otherRead, otherSaved, ownerAfter };
}, Effect.scoped);

const clientCommandId = Effect.fn("clientCommandId")(function* (context: Scenario.ScenarioContext) {
  const owner = yield* Scenario.signUpVerified(context, emailFor("command-id-owner", context));
  const other = yield* Scenario.signUpVerified(context, emailFor("command-id-other", context));
  const asOwner = yield* onboardingFor({ context, browser: owner.browser, userId: owner.userId });
  const asOther = yield* onboardingFor({ context, browser: other.browser, userId: other.userId });
  const target = asOwner.target;
  const ownersId = yield* makeClientCommandId(target);

  const ownResult = yield* sent({
    context,
    step: "save the profile under the owner's own command id",
    call: asOwner.client.SaveProfile({ userId: target, profile: ada }, { commandId: ownersId }),
  });

  const resent = yield* command({
    context,
    step: "resend under the owner's command id with the same profile",
    call: asOwner.client.SaveProfile({ userId: target, profile: ada }, { commandId: ownersId }),
  });

  const reused = yield* command({
    context,
    step: "resend under the owner's command id with another profile",
    call: asOwner.client.SaveProfile({ userId: target, profile: grace }, { commandId: ownersId }),
  });

  const replayed = yield* command({
    context,
    step: "replay the owner's command id as another client",
    call: asOther.client.SaveProfile({ userId: target, profile: grace }, { commandId: ownersId }),
  });

  const scheduled = yield* command({
    context,
    step: "send under the id of the owner's scheduled churn",
    call: asOwner.client.StopReminders({ userId: target }, { commandId: "churn:1" }),
  });

  const after = yield* read({
    context,
    step: "read progress after the refused commands",
    call: asOwner.client.ClientProgress.get(target, including(ownResult.atLeast)),
  });

  return { ownerId: owner.userId, ownersId, own: ownResult.answered, resent, reused, replayed, scheduled, after };
}, Effect.scoped);

const anonymous = Effect.fn("anonymous")(function* (
  context: Scenario.ScenarioContext,
  onboardingUrl: string | undefined,
) {
  const browser = yield* Scenario.openBrowser(context);
  const { client, target } = yield* onboardingFor({ context, browser, userId: "u-anonymous" });

  const progress = yield* read({
    context,
    step: "read progress without a session",
    call: client.ClientProgress.get(target),
  });

  const profile = yield* command({
    context,
    step: "save a profile without a session",
    call: client.SaveProfile({ userId: target, profile: ada }),
  });

  const terms = yield* command({
    context,
    step: "accept the terms without a session",
    call: client.AcceptTerms({ userId: target }),
  });

  const submitted = yield* command({
    context,
    step: "submit without a session",
    call: client.Submit({ userId: target }),
  });

  return { progress, profile, terms, submitted, onboardingUrl: onboardingUrl ?? null };
}, Effect.scoped);

const unexpectedState = (step: string, tag: string) =>
  Scenario.ScenarioStepFailed.make({
    step,
    status: null,
    guidance:
      `The workflow was ${tag} here. The scenario's earlier steps decide the state, so an earlier command was ` +
      "refused or recorded something else; the assertions on the other scenarios show which.",
  });

const stateAs = Effect.fnUntraced(function* <Tag extends ClientOnboardingState["_tag"]>(input: {
  readonly context: Scenario.ScenarioContext;
  readonly step: string;
  readonly tag: Tag;
  readonly call: Effect.Effect<ClientOnboardingState | null, ClientError>;
}) {
  yield* Ref.set(input.context.currentStep, input.step);

  return yield* input.call.pipe(
    Effect.catchIf(isRefusal, (error) => Effect.fail(unexpectedState(input.step, error._tag))),
    Effect.catchTag("RpcClientError", () => Effect.fail(unreachable(input.step))),
    Effect.catchDefect(() => Effect.fail(died(input.step))),
    Effect.filterOrFail(
      (state): state is Types.ExtractTag<ClientOnboardingState, Tag> => state?._tag === input.tag,
      (state) => unexpectedState(input.step, state?._tag ?? "absent"),
    ),
  );
});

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
  Array.map(recorded, (item) => ({
    to: item.to,
    subject: item.subject,
    secondsAfter: secondsAfter(anchor, item.recordedAt),
  }));

const viewRecipients = (
  recorded: ReadonlyArray<RecordedReminder>,
): ReadonlyArray<{ readonly to: string; readonly subject: string }> =>
  Array.map(recorded, (item) => ({ to: item.to, subject: item.subject }));

const remindersAndChurn = Effect.fn("remindersAndChurn")(function* (
  context: Scenario.ScenarioContext,
  reminders: Cloudflare.KV.ReadNamespaceClient,
) {
  const email = emailFor("reminders", context);
  const { browser, userId } = yield* Scenario.signUpVerified(context, email);
  const { client, target } = yield* onboardingFor({ context, browser, userId });
  const get = (atLeast?: Receipt) => client.ClientProgress.get(target, including(atLeast));

  const startResult = yield* sent({
    context,
    step: "start onboarding",
    call: client.StartOnboarding({ userId: target }),
  });

  const started = yield* stateAs({
    context,
    step: "read the started workflow",
    tag: "NeedsProfile",
    call: get(startResult.atLeast),
  });

  const scheduled = yield* Scenario.awaitRecordedReminders(context, reminders, email, 3);

  const churned = yield* stateAs({
    context,
    step: "read progress until the workflow churns",
    tag: "Churned",
    call: untilChurned(get()),
  });

  const beforeResume = yield* Scenario.awaitRecordedReminders(context, reminders, email, 0);

  const resumeResult = yield* sent({
    context,
    step: "start onboarding again after churning",
    call: client.StartOnboarding({ userId: target }),
  });

  const afterResume = yield* stateAs({
    context,
    step: "read the resumed workflow",
    tag: "NeedsProfile",
    call: get(resumeResult.atLeast),
  });

  const afterResumeRecorded = yield* Scenario.awaitRecordedReminders(context, reminders, email, 4);

  return {
    email,
    userId,
    scheduled: viewReminders(started.startedAt, scheduled),
    churned: {
      secondsAfterStart: secondsAfter(started.startedAt, churned.churnedAt),
      resume: { state: churned.resume._tag, generation: churned.resume.generation },
    },
    recordedBeforeResume: beforeResume.length,
    resumed: resumeResult.answered,
    generations: { started: started.generation, resumed: afterResume.generation },
    afterResume: viewReminders(churned.churnedAt, afterResumeRecorded.slice(3, 4)),
  };
}, Effect.scoped);

const reminderSettleTime = "30 seconds";

const stopReminders = Effect.fn("stopReminders")(function* (
  context: Scenario.ScenarioContext,
  reminders: Cloudflare.KV.ReadNamespaceClient,
) {
  const email = emailFor("stop", context);
  const { browser, userId } = yield* Scenario.signUpVerified(context, email);
  const { client, target } = yield* onboardingFor({ context, browser, userId });
  const get = (atLeast?: Receipt) => client.ClientProgress.get(target, including(atLeast));

  const startResult = yield* sent({
    context,
    step: "start onboarding",
    call: client.StartOnboarding({ userId: target }),
  });

  const started = yield* stateAs({
    context,
    step: "read the started workflow",
    tag: "NeedsProfile",
    call: get(startResult.atLeast),
  });

  const first = yield* Scenario.awaitRecordedReminders(context, reminders, email, 1);

  const stopResult = yield* sent({
    context,
    step: "stop reminders after the first",
    call: client.StopReminders({ userId: target }),
  });

  const afterStop = yield* stateAs({
    context,
    step: "read the workflow after stopping reminders",
    tag: "NeedsProfile",
    call: get(stopResult.atLeast),
  });

  const churned = yield* stateAs({
    context,
    step: "read progress until the workflow churns",
    tag: "Churned",
    call: untilChurned(get()),
  });

  yield* Ref.set(context.currentStep, "wait for any late reminder to reach the recorder");
  yield* Effect.sleep(reminderSettleTime);

  const recorded = yield* Scenario.awaitRecordedReminders(context, reminders, email, 1);

  return {
    email,
    userId,
    first: viewReminders(started.startedAt, first),
    stopped: stopResult.answered,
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
  context: Scenario.ScenarioContext,
  reminders: Cloudflare.KV.ReadNamespaceClient,
) {
  const email = emailFor("activity", context);
  const { browser, userId } = yield* Scenario.signUpVerified(context, email);
  const { client, target } = yield* onboardingFor({ context, browser, userId });
  const get = (atLeast?: Receipt) => client.ClientProgress.get(target, including(atLeast));

  const startResult = yield* sent({
    context,
    step: "start onboarding",
    call: client.StartOnboarding({ userId: target }),
  });

  const started = yield* stateAs({
    context,
    step: "read the started workflow",
    tag: "NeedsProfile",
    call: get(startResult.atLeast),
  });

  yield* Ref.set(context.currentStep, `wait ${activityDelay} before saving the profile`);
  yield* Effect.sleep(activityDelay);

  const saveResult = yield* sent({
    context,
    step: "save the profile before the first reminder",
    call: client.SaveProfile({ userId: target, profile: ada }),
  });

  const afterSave = yield* stateAs({
    context,
    step: "read the workflow after saving the profile",
    tag: "NeedsTerms",
    call: get(saveResult.atLeast),
  });

  yield* Scenario.awaitRecordedReminders(context, reminders, email, 1);

  yield* Ref.set(
    context.currentStep,
    `wait ${reminderVisibilityWindow} for any other reminder record to become visible`,
  );
  yield* Effect.sleep(reminderVisibilityWindow);

  const recorded: ReadonlyArray<RecordedReminder> = yield* Scenario.awaitRecordedReminders(
    context,
    reminders,
    email,
    1,
  );

  const savedNoEarlierThan = DateTime.addDuration(started.startedAt, activityDelay);

  return {
    email,
    userId,
    saved: saveResult.answered,
    generations: { started: started.generation, saved: afterSave.generation },
    remindersDue: Array.map(recorded, (item) => ({
      subject: item.subject,
      secondsAfterSave: secondsAfter(savedNoEarlierThan, item.recordedAt),
    })),
    recorded: viewRecipients(recorded),
  };
}, Effect.scoped);

const promoteToSuperadmin = Effect.fn("promoteToSuperadmin")(function* (input: {
  readonly context: Scenario.ScenarioContext;
  readonly connectionUrl: Redacted.Redacted;
  readonly userId: string;
}) {
  const step = "promote the user to superadmin over the AuthRuntimeRestricted role";

  yield* Ref.set(input.context.currentStep, step);

  const failed = (guidance: string) => Scenario.ScenarioStepFailed.make({ step, status: null, guidance });

  const pool = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new Pg.Pool({
          connectionString: Redacted.value(input.connectionUrl),
          connectionTimeoutMillis: 10_000,
          query_timeout: 10_000,
          statement_timeout: 5_000,
        }),
    ),
    (opened) => Effect.promise(() => opened.end()),
  );

  const db = drizzle({ client: pool });

  yield* Effect.tryPromise({
    try: () => db.update(user).set({ role: "superadmin" }).where(eq(user.id, input.userId)).returning({ id: user.id }),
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

const superadmin = Effect.fn("superadmin")(function* (
  context: Scenario.ScenarioContext,
  connectionUrl: Redacted.Redacted,
) {
  const { browser, userId } = yield* Scenario.signUpVerified(context, emailFor("superadmin", context));

  yield* promoteToSuperadmin({ context, connectionUrl, userId });

  const me = yield* Scenario.meAs(browser, "GET /api/me as the superadmin");
  const { client, target } = yield* onboardingFor({ context, browser, userId });

  const progress = yield* read({
    context,
    step: "read progress as the superadmin",
    call: client.ClientProgress.get(target),
  });

  const submitted = yield* command({
    context,
    step: "submit as the superadmin",
    call: client.Submit({ userId: target }),
  });

  const statusWrite = yield* browser.post("set status through the admin API", "/api/auth/admin/update-user", {
    userId,
    data: { status: "onboarded" },
  });

  const nameWrite = yield* browser.post("set the name through the admin API", "/api/auth/admin/update-user", {
    userId,
    data: { name: "Onboarding superadmin" },
  });

  const meAfter = yield* Scenario.meAs(browser, "GET /api/me after the admin writes");

  return {
    userId,
    me,
    progress,
    submitted,
    statusWrite: Scenario.authError(statusWrite),
    nameWrite: { status: nameWrite.status },
    meAfter,
  };
}, Effect.scoped);

const runScenarios = (input: {
  readonly run: Scenario.RunContext;
  readonly reminders: Cloudflare.KV.ReadNamespaceClient;
  readonly onboardingUrl: string | undefined;
  readonly authRoleConnectionUrl: Redacted.Redacted;
}) =>
  Effect.all(
    {
      journey: Scenario.runScenario(input.run, journey),
      resume: Scenario.runScenario(input.run, resume),
      outOfOrder: Scenario.runScenario(input.run, outOfOrder),
      crossUser: Scenario.runScenario(input.run, crossUser),
      clientCommandId: Scenario.runScenario(input.run, clientCommandId),
      anonymous: Scenario.runScenario(input.run, (context) => anonymous(context, input.onboardingUrl)),
      superadmin: Scenario.runScenario(input.run, (context) => superadmin(context, input.authRoleConnectionUrl)),
      remindersAndChurn: Scenario.runScenario(
        input.run,
        (context) => remindersAndChurn(context, input.reminders),
        "420 seconds",
      ),
      stopReminders: Scenario.runScenario(
        input.run,
        (context) => stopReminders(context, input.reminders),
        "360 seconds",
      ),
      activityResetsClock: Scenario.runScenario(input.run, (context) => activityResetsClock(context, input.reminders)),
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
          return yield* Scenario.GatewayWithoutUrl.make({
            message:
              "The test stack deployed the gateway Worker without a URL, so no scenario can send requests. " +
              "Check that apps/backend/src/api/worker.ts keeps the workers.dev URL enabled.",
          });
        }

        const origin = new URL(input.apiUrl).origin;

        const outcomes = yield* runScenarios({
          run: { origin, runId: input.runId, records },
          reminders,
          onboardingUrl: input.onboardingUrl,
          authRoleConnectionUrl: input.authRoleConnectionUrl,
        });

        return { origin, outcomes };
      },
      // oxlint-disable-next-line anti-slop/no-reprovide-ambient-service -- Alchemy Action init capture: the init yields HttpClient once, and Alchemy stores the returned runner and runs it later at apply time (registerAction in alchemy/src/Action.ts), outside the services provided around this init
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the Action init is a deploy-time entry point; Alchemy documents providing ReadNamespaceLocal on the init so the reader uses the deploying profile's credentials.
  }).pipe(Effect.provide(Cloudflare.KV.ReadNamespaceLocal)),
);

const Stack = Alchemy.Stack(
  TestStack.onboardingTest.name,
  { providers: Providers.providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const { authDatabase, auth, onboarding, api } = yield* TestStack.composeTestStack();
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
  providers: Providers.providers,
  state: Cloudflare.state(),
  stage: TestStack.onboardingTest.stage,
});

const stackHookTimeout = { timeout: 1_800_000 };

const observationTimeout = { timeout: 10_000 };

const stack = beforeAll(deploy(Stack), stackHookTimeout);

afterAll(Scenario.destroyUnlessKept(destroy(Stack)), stackHookTimeout);

const scenarios = Effect.map(stack, (outputs) => outputs.scenarios);

const decodeReplyTimes = Schema.decodeUnknownOption(
  Schema.Struct({
    ok: Schema.Struct({
      reply: Schema.Struct({
        termsAcceptedAt: Schema.String.pipe(Schema.optionalKey),
        submittedAt: Schema.String.pipe(Schema.optionalKey),
      }),
    }),
  }),
);

const decodeCompletedAt = Schema.decodeUnknownOption(
  Schema.Struct({ ok: Schema.Struct({ completedAt: Schema.String }) }),
);

const recordedAt = (input: {
  readonly observation: Answer;
  readonly field: "termsAcceptedAt" | "submittedAt";
  readonly missing: string;
}): string =>
  Function.pipe(
    input.observation,
    decodeReplyTimes,
    Option.flatMapNullishOr((decoded) => decoded.ok.reply[input.field]),
    Option.getOrElse(() => assert.fail(input.missing)),
  );

const refusedWith = Effect.fnUntraced(function* (error: Refusal) {
  const refused = yield* encodeRefusal(error).pipe(Effect.orDie);

  return { refused };
});

test(
  "a Domain call through the gateway reaches the client's aggregate on the Onboarding Worker",
  Effect.gen(function* () {
    const { outcomes } = yield* scenarios;
    const { userId, fresh, started, profile } = Scenario.observed("journey", outcomes.journey);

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
    const scenario = Scenario.observed("journey", outcomes.journey);
    const stream = `ClientOnboarding/${scenario.userId}`;

    assert.deepStrictEqual(scenario.meBefore, {
      status: 200,
      body: { userId: scenario.userId, role: "client", status: "created" },
    });

    const termsAcceptedAt = recordedAt({
      observation: scenario.terms,
      field: "termsAcceptedAt",
      missing: "Accepting the terms did not record termsAcceptedAt.",
    });

    assert.deepStrictEqual(scenario.terms, {
      ok: { reply: { state: "in-progress", profile: ada, termsAcceptedAt, next: ["profile", "submit"] }, stream },
    });
    assert.deepStrictEqual(
      scenario.termsAgain,
      scenario.terms,
      "Accepting the terms a second time changed the progress. AcceptTerms in ReadyToSubmit must decide no events " +
        "(packages/onboarding/src/Client/ClientOnboarding.aggregate.ts).",
    );

    const submittedAt = recordedAt({
      observation: scenario.submitted,
      field: "submittedAt",
      missing: "Submitting did not record submittedAt.",
    });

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

    const completedAt = Function.pipe(
      scenario.settled,
      decodeCompletedAt,
      Option.map((decoded) => decoded.ok.completedAt),
      Option.getOrElse(() => "missing"),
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
    const { userId, accepted, phoneSignIn, resumed } = Scenario.observed("resume", outcomes.resume);

    const termsAcceptedAt = recordedAt({
      observation: accepted,
      field: "termsAcceptedAt",
      missing: "Accepting the terms on the laptop did not record termsAcceptedAt.",
    });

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
    const { early, after } = Scenario.observed("outOfOrder", outcomes.outOfOrder);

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

    const { ownerId, ownerSaved, otherRead, otherSaved, ownerAfter } = Scenario.observed(
      "crossUser",
      outcomes.crossUser,
    );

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

    const { ownerId, ownersId, own, resent, reused, replayed, scheduled, after } = Scenario.observed(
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
    const { onboardingUrl, ...answers } = Scenario.observed("anonymous", outcomes.anonymous);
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
    const scenario = Scenario.observed("superadmin", outcomes.superadmin);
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

const churnAfter = TestStack.reminderOffsets["1m"] + TestStack.reminderOffsets.churnGrace;

type ReminderView = { readonly to: string; readonly subject: string; readonly secondsAfter: number };

const notBefore = (recorded: ReadonlyArray<ReminderView>, offsets: ReadonlyArray<number>) =>
  Array.map(recorded, (item, index) => ({
    to: item.to,
    subject: item.subject,
    notEarly: item.secondsAfter >= (offsets[index] ?? Number.POSITIVE_INFINITY),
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
    const scenario = Scenario.observed("remindersAndChurn", outcomes.remindersAndChurn);
    const { email } = scenario;

    assert.deepStrictEqual(
      notBefore(scenario.scheduled, [
        TestStack.reminderOffsets["12h"],
        TestStack.reminderOffsets["1w"],
        TestStack.reminderOffsets["1m"],
      ]),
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
      notBefore(scenario.afterResume, [TestStack.reminderOffsets["12h"]]),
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
    const scenario = Scenario.observed("stopReminders", outcomes.stopReminders);
    const { email } = scenario;

    assert.deepStrictEqual(notBefore(scenario.first, [TestStack.reminderOffsets["12h"]]), [reminderMail(email, "12h")]);
    assert.deepStrictEqual(
      { stopped: scenario.stopped, afterStop: scenario.afterStop },
      { stopped: startedReply(scenario.userId), afterStop: { state: "NeedsProfile", reminders: "stopped" } },
    );
    assert.deepStrictEqual(
      notBefore(scenario.recorded, [TestStack.reminderOffsets["12h"]]),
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
    const scenario = Scenario.observed("activityResetsClock", outcomes.activityResetsClock);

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

    const twelveHourReminders = Array.filter(scenario.remindersDue, (item) => item.subject === reminderSubjects["12h"]);

    const observedReminders = yield* Effect.orDie(encodeJson(scenario.remindersDue));
    const recordedReminders = yield* Effect.orDie(encodeJson(scenario.recorded));

    assert.deepStrictEqual(
      Array.map(twelveHourReminders, (item) => ({
        subject: item.subject,
        notEarly: item.secondsAfterSave >= TestStack.reminderOffsets["12h"],
      })),
      [{ subject: reminderSubjects["12h"], notEarly: true }],
      `ReminderRecords, read ${reminderVisibilityWindow} after the first reminder reached it, does not hold ` +
        `exactly one 12 h reminder, or the 12 h one came less than ${TestStack.reminderOffsets["12h"]} seconds after the earliest the save ` +
        "could commit. RemindClient must record nothing for the start's generation. A record carries no generation, " +
        `so a 12 h reminder of the start's generation that is mailed ${activityDelay} or more late passes this check. ` +
        `Observed: ${observedReminders}. ${timersFrom}`,
    );
    assert.deepStrictEqual(
      Array.filter(scenario.recorded, (item) => item.subject === reminderSubjects["12h"]),
      [{ to: scenario.email, subject: reminderSubjects["12h"] }],
      `${reminderVisibilityWindow} after the first reminder was recorded, ReminderRecords does not hold exactly one 12 h ` +
        `reminder for the client. Recorded: ${recordedReminders}.`,
    );
  }),
  observationTimeout,
);
