import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { cloudflareDomainProviders } from "../../src/providers.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import { aggregateStateOf } from "./onboardingState.ts";
import ViewOutboxWorker, { FeedsApi, TickerId } from "./redelivery/view/worker.ts";
import RedeliveryWorker from "./redelivery/worker.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: cloudflareDomainProviders,
  state: Alchemy.localState(),
  dev: true,
});

const Stack = Alchemy.Stack(
  "PouroverRedelivery",
  { providers: cloudflareDomainProviders, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* RedeliveryWorker;
    const views = yield* ViewOutboxWorker;

    return { url: worker.url.as<string>(), viewsUrl: views.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

const DeliveryPath = Schema.NullOr(Schema.Struct({ attempts: Schema.Int, runAt: Schema.Finite }));

const Attempts = Schema.Record(
  Schema.String,
  Schema.Array(
    Schema.Struct({
      startedAt: Schema.Finite,
      endedAt: Schema.Finite,
      outcome: Schema.Literals(["failed", "ok"]),
      path: DeliveryPath,
    }),
  ),
);

const profile = { displayName: "Sam", countryCode: "MT" } as const;

type Recorded = { readonly startedAt: number; readonly endedAt: number; readonly path: typeof DeliveryPath.Type };

type Started = Pick<Recorded, "startedAt" | "path">;

// Which delivery path ran an attempt, from the policy's `domain:inbox` callback row at its start (`path` in
// redelivery/worker.ts): the kick runs before the backstop its receive staged is due, the backstop runs at or after
// that time as the row's first claim, and a failed backstop's first retry runs 30 s after it ended, as its second
// (@alchemy.run/domain src/DurableObjects.ts:470, alchemy src/Workers/Workerd/AlarmCallback.ts:39-46, :444-470).
// A late runtime moves an attempt later on its own path, never earlier, so each check keeps a floor and no ceiling on
// its start. The schedule is bounded by the row instead: its due time is set when the row is staged or claimed, before
// the attempt starts, so lateness only shrinks the gap from the start to it. The backstop is staged 10 s ahead, and a
// claim retries after the callback backoff, 30 s for the first and 60 s for the second (`recoveryDelay`).
const dueWithin = (attempt: Started | undefined, delay: number) =>
  attempt !== undefined && attempt.path !== null && attempt.path.runAt - attempt.startedAt <= delay;

const asKick = (kick: Started | undefined, floor: number) => ({
  path: kick?.path?.attempts,
  beforeItsBackstop: kick !== undefined && kick.startedAt < (kick.path?.runAt ?? -Infinity),
  backstopWithin10s: dueWithin(kick, 10_000),
  notBeforeTheFloor: kick !== undefined && kick.startedAt >= floor,
});

const asBackstop = (backstop: Started | undefined, kick: Started | undefined, floor: number) => ({
  path: backstop?.path?.attempts,
  notBeforeItWasDue: backstop !== undefined && backstop.startedAt >= (kick?.path?.runAt ?? Infinity),
  retryWithin30s: dueWithin(backstop, 30_000),
  notBeforeTheFloor: backstop !== undefined && backstop.startedAt >= floor,
});

const asFirstRetry = (retry: Recorded | undefined, backstop: Recorded | undefined, floor: number) => ({
  path: retry?.path?.attempts,
  afterTheBackoff: retry !== undefined && retry.startedAt >= (backstop?.endedAt ?? Infinity) + 30_000,
  retryWithin60s: dueWithin(retry, 60_000),
  notBeforeTheFloor: retry !== undefined && retry.startedAt >= floor,
});

const kickPath = { path: 0, beforeItsBackstop: true, backstopWithin10s: true, notBeforeTheFloor: true };

const backstopPath = { path: 1, notBeforeItWasDue: true, retryWithin30s: true, notBeforeTheFloor: true };

const firstRetryPath = { path: 2, afterTheBackoff: true, retryWithin60s: true, notBeforeTheFloor: true };

// What a late run is placed against: the aggregate's own commit time, and each attempt from it and from the test's
// clock, with the row it ran on.
const commitOf = (state: ClientOnboardingState) =>
  ClientOnboardingState.guards.Completed(state) || ClientOnboardingState.guards.Finishing(state)
    ? DateTime.toEpochMillis(state.submittedAt)
    : null;

const asJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

// The logger prints nested objects as [Object], so a timeline is logged as its JSON text.
const timelineOf = (attempts: ReadonlyArray<Recorded>, sentAt: number, state: ClientOnboardingState) => {
  const committedAt = commitOf(state);

  return asJson({
    committedAfterSend: committedAt === null ? null : committedAt - sentAt,
    attempts: Array.map(attempts, ({ startedAt, endedAt, path }) => ({
      afterSend: startedAt - sentAt,
      afterCommit: committedAt === null ? null : startedAt - committedAt,
      held: endedAt - startedAt,
      path: path === null ? null : { attempts: path.attempts, dueAfterCommit: path.runAt - (committedAt ?? sentAt) },
    })),
  });
};

const clientFor = Effect.fnUntraced(function* (url: string, userId: string) {
  const http = yield* HttpClient.HttpClient;
  const withCookie = HttpClient.mapRequest(http, HttpClientRequest.setHeader("cookie", `session=${userId}`));

  const protocol = yield* Layer.build(
    Domain.protocolHttp(url).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, withCookie))),
  );

  return yield* Effect.provideContext(ClientOnboardingApi.client, protocol);
});

const attemptsOf = (url: string, userId: string) =>
  HttpClient.get(`${url}/attempts`).pipe(
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(Attempts)),
    Effect.map((attempts) => attempts[userId] ?? []),
  );

const submitted = Effect.fnUntraced(function* (url: string, userId: string) {
  const client = yield* clientFor(url, userId);
  const target = UserId.make(userId);

  yield* client
    .SaveProfile({ userId: target, profile })
    .pipe(
      Effect.retry({ while: Predicate.isTagged("RpcClientError"), schedule: Schedule.spaced("1 second"), times: 30 }),
    );

  yield* client.AcceptTerms({ userId: target });
  const submittedAt = yield* Clock.currentTimeMillis;
  const reply = yield* client.Submit({ userId: target });

  return { client, target, submittedAt, reply: reply.reply.state, receipt: reply };
});

type Receipt = { readonly stream: string; readonly version: number };

// A command's reply carries its stream and the version its events reached, which is the last event's seq
// (@alchemy.run/domain src/Kernel.ts:985, :1004-1005, :1175), and a policy marks each delivery it accepts
// `seen:<stream>:<seq>` (@alchemy.run/domain src/DurableObjects.ts:1572-1573). So each Submit's receipt names the
// marker its delivery leaves.
const markersOf = (receipts: ReadonlyArray<Receipt>) =>
  Array.map(receipts, ({ stream, version }) => `seen:${stream}:${version}`);

// Both Submits wrote to the user's stream, and the repeat recorded exactly one event after the first.
const submitsOf = ([submit, repeat]: ReadonlyArray<Receipt>) => ({
  stream: submit?.stream,
  oneEventApart: submit !== undefined && repeat !== undefined && repeat.version === submit.version + 1,
});

test(
  "redelivers a fast-failing account write until the workflow completes, with the callback backoff",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const { target, submittedAt, reply } = yield* submitted(url, "u-fast");

    const completed = yield* aggregateStateOf(url, target).pipe(
      Effect.repeat({ schedule: Schedule.spaced("1 second"), until: Predicate.isTagged("Completed"), times: 120 }),
    );

    const attempts = yield* attemptsOf(url, "u-fast");
    const [kick, backstop, retry] = attempts;
    const timeline = yield* timelineOf(attempts, submittedAt, completed);

    yield* Effect.logInfo("Redelivery fast").pipe(Effect.annotateLogs({ reply, state: completed._tag, timeline }));

    expect({
      reply,
      state: completed._tag,
      outcomes: Array.map(attempts, ({ outcome }) => outcome),
      kick: asKick(kick, submittedAt),
      backstop: asBackstop(backstop, kick, submittedAt + 9_000),
      firstRetry: asFirstRetry(retry, backstop, submittedAt + 38_000),
    }).toStrictEqual({
      reply: "finishing",
      state: "Completed",
      outcomes: ["failed", "failed", "ok"],
      kick: kickPath,
      backstop: backstopPath,
      firstRetry: firstRetryPath,
    });
  }).pipe(Effect.scoped),
  { timeout: 240_000 },
);

const Snapshots = Schema.Record(
  Schema.String,
  Schema.Array(
    Schema.Struct({
      attempt: Schema.Finite,
      label: Schema.String,
      at: Schema.Finite,
      object: Schema.String,
      rows: Schema.Array(Schema.String),
      seen: Schema.Array(Schema.String),
    }),
  ),
);

const snapshotsOf = (url: string, userId: string) =>
  HttpClient.get(`${url}/snapshots`).pipe(
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(Snapshots)),
    Effect.map((snapshots) => snapshots[userId] ?? []),
  );

const Injections = Schema.Record(
  Schema.String,
  Schema.Array(
    Schema.Struct({
      injection: Schema.String,
      installedAt: Schema.Finite,
      firedAt: Schema.NullOr(Schema.Finite),
    }),
  ),
);

const injectionOf = (url: string, userId: string) =>
  HttpClient.get(`${url}/injections`).pipe(
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(Injections)),
    Effect.map((injections) => {
      const installed = injections[userId] ?? [];

      return Option.getOrElse(
        Array.findFirst(installed, ({ firedAt }) => firedAt !== null),
        () => installed[0],
      );
    }),
  );

const attemptsReach = (url: string, userId: string, count: number) =>
  attemptsOf(url, userId).pipe(
    Effect.repeat({ schedule: Schedule.spaced("1 second"), until: (attempts) => attempts.length >= count, times: 150 }),
  );

type Snapshot = (typeof Snapshots.Type)[string][number];

const snapshotOf = (taken: ReadonlyArray<Snapshot>, attempt: number, label: string) =>
  Option.getOrUndefined(Array.findFirst(taken, (snapshot) => snapshot.attempt === attempt && snapshot.label === label));

const snapshotTaken = (url: string, userId: string, attempt: number, label: string) =>
  snapshotsOf(url, userId).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (taken) => snapshotOf(taken, attempt, label) !== undefined,
      times: 120,
    }),
  );

// A delivery's `seen:<source>:<seq>` marker is written when the policy accepts it, and its `inbox:` row is deleted
// only after its work succeeds (@alchemy.run/domain src/DurableObjects.ts, `receive` and `queue`). A row whose
// attempt is no longer pending calls no adapter, so the inbox is where its delivery shows.
const inboxOf = (snapshot: Snapshot | undefined, receipts: ReadonlyArray<Receipt>) => {
  const markers = markersOf(receipts);
  const seen = snapshot?.seen ?? [];

  return {
    rows: snapshot?.rows,
    seen: { missing: Array.difference(markers, seen), extra: Array.difference(seen, markers) },
  };
};

// The first row's retry after the fault completes the workflow, so the repeated Submit's row calls no adapter. Its
// delivery shows in the policy's inbox: `inbox` reads the queue in the snapshots that retry, attempt 1, took.
const afterRepeatedSubmit = Effect.fnUntraced(function* (
  url: string,
  userId: string,
  recorded: number,
  labels: ReadonlyArray<string>,
) {
  const { client, target, receipt } = yield* submitted(url, userId);

  yield* injectionOf(url, userId).pipe(
    Effect.repeat({ schedule: Schedule.spaced("200 millis"), until: Predicate.isNotUndefined, times: 100 }),
  );

  const repeated = yield* client.Submit({ userId: target });

  const final = yield* aggregateStateOf(url, target).pipe(
    Effect.repeat({ schedule: Schedule.spaced("1 second"), until: Predicate.isTagged("Completed"), times: 150 }),
  );

  const attempts = yield* attemptsReach(url, userId, recorded);
  const snapshots = yield* snapshotTaken(url, userId, 1, labels.at(-1) ?? "start");
  const injected = yield* injectionOf(url, userId);
  const firedAt = injected?.firedAt ?? Infinity;

  yield* Effect.logInfo("Delivery fault").pipe(Effect.annotateLogs({ userId, attempts, injected, snapshots }));

  return {
    repeated: repeated.reply.state,
    state: final._tag,
    fired: injected?.firedAt !== null && injected?.firedAt !== undefined,
    afterFault: Function.pipe(
      attempts,
      Array.filter(({ startedAt }) => startedAt >= firedAt),
      Array.map(({ outcome }) => outcome),
    ),
    submits: submitsOf([receipt, repeated]),
    inbox: Array.map(labels, (label) => ({ label, ...inboxOf(snapshotOf(snapshots, 1, label), [receipt, repeated]) })),
  };
});

// The hung receive never runs its transaction, so it writes no `seen:` marker. The repeated Submit's marker, with its
// row gone, shows the aggregate redelivered it and the policy took it.
test(
  "aggregate outbox: a policy receive that hangs past the outbox backstop until workerd resets the policy is " +
    "redelivered without another Submit",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const run = yield* afterRepeatedSubmit(url, "u-outbox-overlap", 1, ["30000 ms after the attempt"]);

    expect(run).toStrictEqual({
      repeated: "finishing",
      state: "Completed",
      fired: true,
      afterFault: ["ok"],
      submits: { stream: "ClientOnboarding/u-outbox-overlap", oneEventApart: true },
      inbox: [{ label: "30000 ms after the attempt", rows: [], seen: { missing: [], extra: [] } }],
    });
  }).pipe(Effect.scoped),
  { timeout: 300_000 },
);

const Takes = Schema.Record(
  Schema.String,
  Schema.Array(Schema.Struct({ startedAt: Schema.Finite, count: Schema.Finite })),
);

const Hangs = Schema.Record(
  Schema.String,
  Schema.Struct({ installedAt: Schema.Finite, firedAt: Schema.NullOr(Schema.Finite) }),
);

const takesOf = (url: string, key: string) =>
  HttpClient.get(`${url}/takes`).pipe(
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(Takes)),
    Effect.map((takes) => takes[key] ?? []),
  );

const hangOf = (url: string, key: string) =>
  HttpClient.get(`${url}/hangs`).pipe(
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(Hangs)),
    Effect.map((hangs) => hangs[key]),
  );

test(
  "view outbox: a View's delivery that hangs past the View's backstop until workerd resets its policy is " +
    "redelivered without another command",
  Effect.gen(function* () {
    const { viewsUrl } = yield* stack;
    const key = "f-view-overlap";
    const http = yield* HttpClient.HttpClient;

    const protocol = yield* Layer.build(
      Domain.protocolHttp(viewsUrl).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, http))),
    );

    const client = yield* Effect.provideContext(FeedsApi.client, protocol);
    const target = TickerId.make(key);

    yield* client
      .Bump({ tickerId: target })
      .pipe(
        Effect.retry({ while: Predicate.isTagged("RpcClientError"), schedule: Schedule.spaced("1 second"), times: 30 }),
      );

    yield* hangOf(viewsUrl, key).pipe(
      Effect.repeat({ schedule: Schedule.spaced("200 millis"), until: Predicate.isNotUndefined, times: 150 }),
    );

    yield* client.Bump({ tickerId: target });

    const takes = yield* takesOf(viewsUrl, key).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("1 second"),
        until: (taken) => Array.some(taken, ({ count }) => count === 2),
        times: 150,
      }),
    );

    const hang = yield* hangOf(viewsUrl, key);
    const firedAt = hang?.firedAt ?? Infinity;
    const second = Option.getOrUndefined(Array.findFirst(takes, ({ count }) => count === 2));

    yield* Effect.logInfo("View outbox").pipe(
      Effect.annotateLogs({
        hang,
        takes: Array.map(takes, (take) => ({ ...take, afterFault: take.startedAt - firedAt })),
      }),
    );

    expect({
      fired: hang?.firedAt !== null && hang?.firedAt !== undefined,
      counts: Array.map(takes, ({ count }) => count),
      secondOutlivedTheBackstop: second !== undefined && second.startedAt - firedAt >= 10_000,
    }).toStrictEqual({ fired: true, counts: [1, 2], secondOutlivedTheBackstop: true });
  }).pipe(Effect.scoped),
  { timeout: 300_000 },
);

// Last, and alone: locally, aborting one policy instance also broke the account write running in another instance of
// that class (measured on workerd 1.20261012.1).
test(
  "crash: rows a policy committed before it crashed, ahead of their kick, reach the restarted instance",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const run = yield* afterRepeatedSubmit(url, "u-crash-staged", 2, ["start", "1000 ms after the attempt"]);

    expect(run).toStrictEqual({
      repeated: "finishing",
      state: "Completed",
      fired: true,
      afterFault: ["ok"],
      submits: { stream: "ClientOnboarding/u-crash-staged", oneEventApart: true },
      inbox: [
        { label: "start", rows: ["inbox:000000000001", "inbox:000000000002"], seen: { missing: [], extra: [] } },
        { label: "1000 ms after the attempt", rows: [], seen: { missing: [], extra: [] } },
      ],
    });
  }).pipe(Effect.scoped),
  { timeout: 300_000 },
);
