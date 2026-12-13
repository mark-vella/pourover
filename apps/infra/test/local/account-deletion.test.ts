import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Domain from "@alchemy.run/domain";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import ApiWorker from "@pourover/backend";
import { ACCOUNT_WRITE_KEY } from "@pourover/backend/auth/AccountWriteKey";
import { AuthWorker } from "@pourover/backend/auth/binding";
import { OnboardingWorker } from "@pourover/backend/onboarding/binding";
import { MaintenanceCredentialId } from "@pourover/backend/onboarding/maintenance/MaintenanceAdmission";
import { REMINDER_OFFSETS, reminderOffsetsBinding } from "@pourover/backend/onboarding/recording/ReminderOffsets";
import { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import {
  CLIENT_MAINTENANCE_REAPPLY_PATH,
  ReappliedErasure,
  ReapplyAnswer,
  ReapplyResult,
} from "@pourover/onboarding/ClientMaintenanceReapply";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { ClientMaintenanceKey, composeClientMaintenance } from "../../src/composeClientMaintenance.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import DeletionAuthWorker from "./account-deletion/auth.ts";
import DeletionOnboardingWorker from "./account-deletion/worker.ts";
import { objectsHolding } from "./objectsHolding.ts";

const providers = Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
  dev: true,
});

const stackName = "PouroverAccountDeletion";

// No reminder falls due before the first case's reapply, which came 4 s after its AcceptTerms in a run on 2026-11-30, so
// no restored job records before it. The churn case waits for 1m, churnGrace and expireAfterChurn, 25 s.
const offsets = { "12h": 20, "1w": 21, "1m": 22, churnGrace: 1, expireAfterChurn: 2 };

const Stack = Alchemy.Stack(
  stackName,
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const { auth, onboarding, api, ingress } = yield* Effect.all(
      {
        auth: AuthWorker,
        onboarding: OnboardingWorker,
        api: ApiWorker,
        ingress: composeClientMaintenance({
          credentialId: MaintenanceCredentialId.make("deletion-drill"),
          expiresAt: DateTime.makeUnsafe("2030-01-01T00:00:00.000Z"),
        }),
      },
      { concurrency: 1 },
    ).pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test stack is a deployment entry point; it builds the real gateway and maintenance ingress against an Onboarding Worker that hosts the real model with an emulated restore, and an auth Worker that records its deletions.
      Effect.provide(DeletionOnboardingWorker.pipe(Layer.provideMerge(DeletionAuthWorker))),
    );

    const maintenanceKey = yield* Effect.map(ClientMaintenanceKey, (secret) => secret.text);
    const reminderOffsets = yield* reminderOffsetsBinding(offsets).pipe(Effect.orDie);
    const accountWriteKey = yield* Alchemy.Random("AccountWriteKey");

    yield* onboarding.bind`${REMINDER_OFFSETS}`({ bindings: [reminderOffsets] });
    yield* auth.bind`${ACCOUNT_WRITE_KEY}`({ env: { [ACCOUNT_WRITE_KEY]: accountWriteKey.text } });
    yield* onboarding.bind`${ACCOUNT_WRITE_KEY}`({ env: { [ACCOUNT_WRITE_KEY]: accountWriteKey.text } });

    return {
      gateway: api.url.as<string>(),
      ingress: ingress.url.as<string>(),
      onboarding: onboarding.url.as<string>(),
      onboardingWorker: onboarding.workerName.as<string>(),
      maintenanceKey,
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

const Observed = Schema.Array(
  Schema.Struct({
    command: Schema.String,
    state: Schema.String,
    version: Schema.Int,
    events: Schema.Array(Schema.Int),
    receipts: Schema.Array(Schema.Int),
    scheduled: Schema.Array(Schema.String),
  }),
);

type Ledger = typeof Ledger.Type;

const Ledger = Schema.Array(
  Schema.Struct({
    kind: Schema.String,
    through: Schema.Int,
    recordedAt: Schema.String,
    generation: Schema.Int.pipe(Schema.NullOr),
  }),
);

const getJson = <S extends Schema.Top>(url: string, schema: S) =>
  HttpClient.get(url).pipe(
    Effect.filterOrFail((response) => response.status === 200),
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
  );

const clientAs = Effect.fnUntraced(function* (gateway: string, userId: string) {
  const http = yield* HttpClient.HttpClient;
  const withCookie = HttpClient.mapRequest(http, HttpClientRequest.setHeader("cookie", `session=${userId}`));

  const protocol = yield* Domain.protocolHttp(`${gateway}/api/onboarding/client`).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, withCookie)),
    Layer.build,
  );

  return yield* Effect.provideContext(ClientOnboardingApi.client, protocol);
});

// workerd may still be starting the Onboarding Worker when the stack reports done; until it runs, its local registry
// answers the gateway's binding with a 503.
const untilReachable = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({
      while: (error) =>
        Predicate.isTagged(error, "RpcClientError") || Predicate.isTagged(error, "AuthenticationUnavailable"),
      schedule: Schedule.spaced("1 second"),
      times: 30,
    }),
  );

const observeAggregate = Effect.fnUntraced(function* (
  gateway: string,
  target: { readonly onboarding: string; readonly userId: string },
) {
  const intruder = yield* clientAs(gateway, "u-del-intruder");

  yield* intruder
    .StopReminders({ userId: UserId.make(target.userId) })
    .pipe(untilReachable, Effect.flip, Effect.filterOrFail(Predicate.isTagged("OnboardingForbidden")));

  const observed = yield* getJson(`${target.onboarding}/observed/${target.userId}`, Observed);
  const { command: _command, ...rows } = yield* Effect.fromNullishOr(Array.last(observed).pipe(Option.getOrUndefined));

  return rows;
});

const untilScheduled = (
  gateway: string,
  target: { readonly onboarding: string; readonly userId: string; readonly job: string },
) =>
  observeAggregate(gateway, { onboarding: target.onboarding, userId: target.userId }).pipe(
    Effect.repeat({ schedule: Schedule.spaced("500 millis"), until: (obs) => obs.scheduled.includes(target.job) }),
    Effect.timeout("30 seconds"),
  );

const restoreTo = (
  gateway: string,
  target: { readonly onboarding: string; readonly userId: string; readonly point: string },
) =>
  HttpClient.get(`${target.onboarding}/restore/${target.userId}?point=${target.point}`).pipe(
    Effect.filterOrFail((response) => response.status === 204),
    Effect.andThen(observeAggregate(gateway, { onboarding: target.onboarding, userId: target.userId })),
  );

const reapply = (ingress: string, target: { readonly key: Redacted.Redacted; readonly userId: string }) =>
  HttpClientRequest.post(`${ingress}${CLIENT_MAINTENANCE_REAPPLY_PATH}`).pipe(
    HttpClientRequest.bearerToken(Redacted.value(target.key)),
    HttpClientRequest.bodyJson({ target: target.userId }),
    Effect.flatMap(HttpClient.execute),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(ReapplyAnswer)),
  );

const ledgerOf = (onboarding: string, userId: string) => getJson(`${onboarding}/ledger/${userId}`, Ledger);

const untilLedgered = (onboarding: string, target: { readonly userId: string; readonly entries: number }) =>
  ledgerOf(onboarding, target.userId).pipe(
    Effect.repeat({ schedule: Schedule.spaced("500 millis"), until: (held) => held.length === target.entries }),
    Effect.timeout("75 seconds"),
  );

const authDeletionsOf = (gateway: string, userId: string) =>
  getJson(`${gateway}/api/auth/user-deletions/${userId}`, Schema.Int);

const untilAuthDeletions = (gateway: string, target: { readonly userId: string; readonly deletions: number }) =>
  authDeletionsOf(gateway, target.userId).pipe(
    Effect.repeat({ schedule: Schedule.spaced("500 millis"), until: (count) => count === target.deletions }),
    Effect.timeout("75 seconds"),
  );

// The View's state once it has applied the aggregate's event at `version`, which lasts; the state alone can repeat an
// earlier one.
const viewAt = Effect.fnUntraced(function* (
  gateway: string,
  target: { readonly userId: string; readonly version: number },
) {
  const client = yield* clientAs(gateway, target.userId);

  const stream = `ClientOnboarding/${target.userId}`;

  // beta.88's `atLeast` waits only for a write that exists, and answers at once for a version not yet committed
  // (`waitFor`, @alchemy.run/domain/src/Api.ts:744-750), so the read polls the View's position instead.
  const { state } = yield* client.ClientProgress.snapshot(UserId.make(target.userId)).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("250 millis"),
      until: (snap) => snap.position !== null && snap.position.stream === stream && snap.position.seq >= target.version,
    }),
    Effect.timeout("60 seconds"),
  );

  return state;
});

type HeldQuery = { readonly worker: string; readonly userId: string; readonly text: string };

/** Lists the Onboarding Worker object routes whose stored rows hold `text` for `userId`. */
const heldBy = Effect.fnUntraced(function* (onboarding: string, query: HeldQuery) {
  const named = yield* getJson(
    `${onboarding}/objects/${query.userId}`,
    Schema.Array(Schema.Struct({ route: Schema.String, file: Schema.String })),
  );

  return yield* objectsHolding({ worker: query.worker, text: query.text, named });
});

const untilNoObjectHolds = (onboarding: string, query: HeldQuery) =>
  heldBy(onboarding, query).pipe(
    Effect.repeat({ schedule: Schedule.spaced("500 millis"), until: (held) => held.length === 0 }),
    Effect.timeout("30 seconds"),
  );

const outcomeOf = (result: ReapplyResult) =>
  ReapplyResult.match(result, {
    Erased: (erased) => `Erased ${erased.counts.events} events`,
    ReExpired: (expired) => `ReExpired at ${expired.through}`,
    ReDeleted: (deleted) => `ReDeleted at ${deleted.through}`,
    NothingToErase: (nothing) => `NothingToErase at version ${nothing.version}`,
    BehindUnhandled: (behind) => `BehindUnhandled in ${behind.state} at version ${behind.version}`,
    NotReapplied: () => "NotReapplied",
  });

const reappliedOf = (answer: ReapplyAnswer) =>
  Array.map(answer.reapplied, (entry) => {
    const authUser = ReappliedErasure.match(entry, {
      Case: () => "",
      Deletion: (deletion) => (deletion.authUser === undefined ? "" : `, auth user ${deletion.authUser}`),
      Churn: () => "",
    });

    return `${entry._tag} ${entry.through}: ${outcomeOf(entry.result)}${authUser}`;
  });

const kinds = (ledger: Ledger) =>
  Array.map(
    ledger,
    (entry) => `${entry.kind} ${entry.through}${entry.generation === null ? "" : ` of generation ${entry.generation}`}`,
  );

const holdsAggregate = (held: ReadonlyArray<string>) => held.includes("Onboarding.ClientOnboardingAggregate");

test(
  "a client's deletion through the gateway leaves no stored profile, one Deletion row and a deleted auth user, and reapply deletes a restored workflow again",
  Effect.gen(function* () {
    const { gateway, ingress, onboarding, onboardingWorker, maintenanceKey } = yield* stack;
    const userId = "u-del-delphine";
    const target = UserId.make(userId);
    const client = yield* clientAs(gateway, userId);

    yield* client
      .SaveProfile({ userId: target, profile: { displayName: "Delphine", countryCode: "MT" } })
      .pipe(untilReachable);
    yield* client.AcceptTerms({ userId: target });
    yield* untilScheduled(gateway, { onboarding, userId, job: "churn:2" });
    const beforeDeletion = yield* heldBy(onboarding, { worker: onboardingWorker, userId, text: "Delphine" });
    const deletion = yield* client.DeleteAccount({ userId: target });
    const firstAuthDeletions = yield* untilAuthDeletions(gateway, { userId, deletions: 1 });
    const afterDeletion = yield* untilNoObjectHolds(onboarding, { worker: onboardingWorker, userId, text: "Delphine" });
    const deleted = yield* observeAggregate(gateway, { onboarding, userId });
    const ledgered = yield* ledgerOf(onboarding, userId);
    const restored = yield* restoreTo(gateway, { onboarding, userId, point: "before-delete" });
    const afterRestore = yield* heldBy(onboarding, { worker: onboardingWorker, userId, text: "Delphine" });
    const answer = yield* reapply(ingress, { key: maintenanceKey, userId });
    const authDeletions = yield* untilAuthDeletions(gateway, { userId, deletions: 3 });
    const afterReapply = yield* untilNoObjectHolds(onboarding, { worker: onboardingWorker, userId, text: "Delphine" });
    const ledger = yield* untilLedgered(onboarding, { userId, entries: 2 });
    const redeleted = yield* observeAggregate(gateway, { onboarding, userId });
    const holdingUserId = yield* heldBy(onboarding, { worker: onboardingWorker, userId, text: userId });

    expect({
      beforeDeletion: holdsAggregate(beforeDeletion),
      deletion: deletion.reply,
      firstAuthDeletions,
      afterDeletion,
      deleted,
      ledgered: kinds(ledgered),
      restored: { state: restored.state, version: restored.version, events: restored.events },
      afterRestore: holdsAggregate(afterRestore),
      answer: { version: answer.version, reapplied: reappliedOf(answer) },
      authDeletions,
      afterReapply,
      ledger: kinds(ledger),
      recordedAgain: ledger[0]?.recordedAt !== ledgered[0]?.recordedAt,
      redeleted,
      holdingUserId,
    }).toStrictEqual({
      beforeDeletion: true,
      deletion: { state: "not-started", next: [] },
      firstAuthDeletions: 1,
      afterDeletion: [],
      deleted: { state: "Deleted", version: 3, events: [], receipts: [], scheduled: [] },
      ledgered: ["Deletion 3"],
      restored: { state: "ReadyToSubmit", version: 2, events: [1, 2] },
      afterRestore: true,
      answer: {
        version: { before: 2, after: 3 },
        reapplied: ["Deletion 3: ReDeleted at 4, auth user deleted"],
      },
      authDeletions: 3,
      afterReapply: [],
      ledger: ["Deletion 3", "Deletion 4"],
      recordedAgain: true,
      redeleted: { state: "Deleted", version: 4, events: [], receipts: [], scheduled: [] },
      holdingUserId: [
        "CaseErasureLedger",
        "Onboarding.CaseErasurePolicy",
        "Onboarding.ClientProgressView",
        "Onboarding.RemindersPolicy",
      ],
    });
  }),
  { timeout: 180_000 },
);

test(
  "reapply expires again a churned workflow restored to before its expiry, so its profile is erased again",
  Effect.gen(function* () {
    const { gateway, ingress, onboarding, onboardingWorker, maintenanceKey } = yield* stack;
    const userId = "u-del-churn-cyrus";
    const target = UserId.make(userId);
    const client = yield* clientAs(gateway, userId);

    yield* client.StopReminders({ userId: target }).pipe(untilReachable);
    yield* client.SaveProfile({ userId: target, profile: { displayName: "Cyrus", countryCode: "MT" } });
    // Churned lasts only `expireAfterChurn`, 2 seconds, so a read can miss it. The expiry is WorkflowExpired at version
    // 4, after StopReminders, ProfileSaved and Churned; the View reads NotStarted from version 1 on, so it is read at 4.
    const ledgered = yield* untilLedgered(onboarding, { userId, entries: 1 });
    const expired = yield* viewAt(gateway, { userId, version: 4 });
    const afterExpiry = yield* untilNoObjectHolds(onboarding, { worker: onboardingWorker, userId, text: "Cyrus" });
    const restored = yield* restoreTo(gateway, { onboarding, userId, point: "before-expiry" });
    const afterRestore = yield* heldBy(onboarding, { worker: onboardingWorker, userId, text: "Cyrus" });
    const answer = yield* reapply(ingress, { key: maintenanceKey, userId });
    const ledger = yield* untilLedgered(onboarding, { userId, entries: 2 });
    const afterReapply = yield* untilNoObjectHolds(onboarding, { worker: onboardingWorker, userId, text: "Cyrus" });
    const reExpired = yield* observeAggregate(gateway, { onboarding, userId });
    const progress = yield* viewAt(gateway, { userId, version: 5 });

    expect({
      expired,
      ledgered: kinds(ledgered),
      afterExpiry,
      restored: { state: restored.state, version: restored.version, events: restored.events },
      afterRestore: holdsAggregate(afterRestore),
      answer: { version: answer.version, reapplied: reappliedOf(answer) },
      ledger: kinds(ledger),
      afterReapply,
      reExpired: { state: reExpired.state, version: reExpired.version, events: reExpired.events },
      progress,
    }).toStrictEqual({
      expired: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
      ledgered: ["Churn 4 of generation 2"],
      afterExpiry: [],
      restored: { state: "Churned", version: 3, events: [1, 2, 3] },
      afterRestore: true,
      answer: {
        version: { before: 3, after: 4 },
        reapplied: ["Churn 4: ReExpired at 5"],
      },
      ledger: ["Churn 4 of generation 2", "Churn 5 of generation 2"],
      afterReapply: [],
      reExpired: { state: "NotStarted", version: 5, events: [] },
      progress: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
    });
  }),
  { timeout: 300_000 },
);

test(
  "reapply finishes a deletion whose erase never ran, with no ledger row, and deletes the auth user",
  Effect.gen(function* () {
    const { gateway, ingress, onboarding, onboardingWorker, maintenanceKey } = yield* stack;
    const userId = "u-del-stranded-sana";
    const target = UserId.make(userId);
    const client = yield* clientAs(gateway, userId);

    yield* client
      .SaveProfile({ userId: target, profile: { displayName: "Sana", countryCode: "MT" } })
      .pipe(untilReachable);
    yield* client.DeleteAccount({ userId: target });

    const skipped = yield* getJson(`${onboarding}/skipped/${userId}`, Schema.Int).pipe(
      Effect.repeat({ schedule: Schedule.spaced("500 millis"), until: (through) => through > 0 }),
      Effect.timeout("60 seconds"),
    );

    const stranded = yield* observeAggregate(gateway, { onboarding, userId });
    const strandedHolds = yield* heldBy(onboarding, { worker: onboardingWorker, userId, text: "Sana" });
    const unledgered = yield* ledgerOf(onboarding, userId);
    const unrequested = yield* authDeletionsOf(gateway, userId);
    const answer = yield* reapply(ingress, { key: maintenanceKey, userId });
    const afterReapply = yield* heldBy(onboarding, { worker: onboardingWorker, userId, text: "Sana" });
    const ledger = yield* ledgerOf(onboarding, userId);
    const authDeletions = yield* authDeletionsOf(gateway, userId);
    const finished = yield* observeAggregate(gateway, { onboarding, userId });

    expect({
      skipped,
      stranded: { state: stranded.state, version: stranded.version, events: stranded.events },
      strandedHolds: holdsAggregate(strandedHolds),
      unledgered,
      unrequested,
      answer: { version: answer.version, reapplied: reappliedOf(answer) },
      afterReapply,
      ledger: kinds(ledger),
      authDeletions,
      finished: {
        state: finished.state,
        version: finished.version,
        events: finished.events,
        scheduled: finished.scheduled,
      },
    }).toStrictEqual({
      skipped: 2,
      stranded: { state: "Deleted", version: 2, events: [1, 2] },
      strandedHolds: true,
      unledgered: [],
      unrequested: 0,
      answer: {
        version: { before: 2, after: 2 },
        reapplied: ["Deletion 2: Erased 2 events, auth user deleted"],
      },
      afterReapply: [],
      ledger: ["Deletion 2"],
      authDeletions: 1,
      finished: { state: "Deleted", version: 2, events: [], scheduled: [] },
    });
  }),
  { timeout: 120_000 },
);

test(
  "a signed-in client's rejected command and read for another id store that id nowhere, and the id's first accepted command lists it",
  Effect.gen(function* () {
    const { gateway, onboarding, onboardingWorker } = yield* stack;
    const commanded = "u-del-commanded-sven";
    const read = "u-del-read-rhea";
    const intruder = yield* clientAs(gateway, "u-del-intruder");

    const refused = yield* intruder.StopReminders({ userId: UserId.make(commanded) }).pipe(untilReachable, Effect.flip);
    const unread = yield* intruder.ClientProgress.get(UserId.make(read)).pipe(Effect.flip);
    const afterCommand = yield* heldBy(onboarding, { worker: onboardingWorker, userId: commanded, text: commanded });
    const afterRead = yield* heldBy(onboarding, { worker: onboardingWorker, userId: read, text: read });
    const owner = yield* clientAs(gateway, read);

    yield* owner.StopReminders({ userId: UserId.make(read) });
    const afterAccepted = yield* heldBy(onboarding, { worker: onboardingWorker, userId: read, text: read });

    expect({
      refused: refused._tag,
      unread: unread._tag,
      afterCommand,
      afterRead,
      listed: Array.intersection(afterAccepted, [
        "Onboarding.ClientOnboardingAggregate",
        "Onboarding.DomainDirectory[ClientOnboarding]",
      ]),
    }).toStrictEqual({
      refused: "OnboardingForbidden",
      unread: "OnboardingForbidden",
      afterCommand: [],
      afterRead: [],
      listed: ["Onboarding.ClientOnboardingAggregate", "Onboarding.DomainDirectory[ClientOnboarding]"],
    });
  }),
  { timeout: 120_000 },
);
