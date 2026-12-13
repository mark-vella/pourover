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

type DeliveryPath = typeof DeliveryPath.Type;

const DeliveryPath = Schema.Struct({ attempts: Schema.Int, runAt: Schema.Finite }).pipe(Schema.NullOr);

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

type Recorded = { readonly startedAt: number; readonly endedAt: number; readonly path: DeliveryPath };

type Started = Pick<Recorded, "startedAt" | "path">;

// Which claim of the policy's `domain:inbox` callback row ran an attempt, from the row at its start (`path` in
// redelivery/worker.ts). Since beta.88 a queue drains only from its callback: the receive's first claim is the first
// attempt, and a failed claim is retried 2 s after it ends, then 4 s, doubling (`recoveryDelay`, alchemy
// src/Workers/Workerd/AlarmCallback.ts). A late runtime moves an attempt later, never earlier, so each check keeps a
// floor and no ceiling on its start. The schedule is bounded by the row instead: its next due time is set when the row
// is claimed, before the attempt starts, so lateness only shrinks the gap from the start to it.
const dueWithin = (attempt: Started | undefined, delay: number) =>
  attempt !== undefined && attempt.path !== null && attempt.path.runAt - attempt.startedAt <= delay;

const asClaim = (input: {
  readonly attempt: Started | undefined;
  readonly retryDelay: number;
  readonly floor: number;
}) => ({
  path: input.attempt?.path?.attempts,
  retryWithin: dueWithin(input.attempt, input.retryDelay),
  notBeforeTheFloor: input.attempt !== undefined && input.attempt.startedAt >= input.floor,
});

const firstClaim = { path: 1, retryWithin: true, notBeforeTheFloor: true };

const secondClaim = { path: 2, retryWithin: true, notBeforeTheFloor: true };

const thirdClaim = { path: 3, notBeforeTheFloor: true };

// What a late run is placed against: the aggregate's own commit time, and each attempt from it and from the test's
// clock, with the row it ran on.
const commitOf = (state: ClientOnboardingState) =>
  ClientOnboardingState.guards.Completed(state) || ClientOnboardingState.guards.Finishing(state)
    ? DateTime.toEpochMillis(state.submittedAt)
    : null;

const asJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

// The logger prints nested objects as [Object], so a timeline is logged as its JSON text.
const timelineOf = (input: {
  readonly attempts: ReadonlyArray<Recorded>;
  readonly sentAt: number;
  readonly state: ClientOnboardingState;
}) => {
  const committedAt = commitOf(input.state);

  return asJson({
    committedAfterSend: committedAt === null ? null : committedAt - input.sentAt,
    attempts: Array.map(input.attempts, (attempt) => ({
      afterSend: attempt.startedAt - input.sentAt,
      afterCommit: committedAt === null ? null : attempt.startedAt - committedAt,
      held: attempt.endedAt - attempt.startedAt,
      path:
        attempt.path === null
          ? null
          : { attempts: attempt.path.attempts, dueAfterCommit: attempt.path.runAt - (committedAt ?? input.sentAt) },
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
  Array.map(receipts, (receipt) => `seen:${receipt.stream}:${receipt.version}`);

// Both Submits wrote to the user's stream, and the repeat recorded exactly one event after the first.
const submitsOf = (receipts: ReadonlyArray<Receipt>) => {
  const [submit, repeat] = receipts;

  return {
    stream: submit?.stream,
    oneEventApart: submit !== undefined && repeat !== undefined && repeat.version === submit.version + 1,
  };
};

test(
  "redelivers a fast-failing account write until the workflow completes, with the callback backoff",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const { target, submittedAt, reply } = yield* submitted(url, "u-fast");

    const completed = yield* aggregateStateOf(url, target).pipe(
      Effect.repeat({ schedule: Schedule.spaced("1 second"), until: Predicate.isTagged("Completed"), times: 120 }),
    );

    const attempts = yield* attemptsOf(url, "u-fast");
    const [first, second, third] = attempts;
    const timeline = yield* timelineOf({ attempts, sentAt: submittedAt, state: completed });

    yield* Effect.logInfo("Redelivery fast").pipe(Effect.annotateLogs({ reply, state: completed._tag, timeline }));

    expect({
      reply,
      state: completed._tag,
      outcomes: Array.map(attempts, (attempt) => attempt.outcome),
      first: asClaim({ attempt: first, retryDelay: 2_000, floor: submittedAt }),
      second: asClaim({ attempt: second, retryDelay: 4_000, floor: (first?.endedAt ?? Infinity) + 2_000 }),
      third: {
        path: third?.path?.attempts,
        notBeforeTheFloor: third !== undefined && third.startedAt >= (second?.endedAt ?? Infinity) + 4_000,
      },
    }).toStrictEqual({
      reply: "finishing",
      state: "Completed",
      outcomes: ["failed", "failed", "ok"],
      first: firstClaim,
      second: secondClaim,
      third: thirdClaim,
    });
  }).pipe(Effect.scoped),
  { timeout: 240_000 },
);

type Snapshot = typeof Snapshot.Type;

const Snapshot = Schema.Struct({
  attempt: Schema.Finite,
  label: Schema.String,
  at: Schema.Finite,
  object: Schema.String,
  rows: Schema.Array(Schema.String),
  seen: Schema.Array(Schema.String),
});

const snapshotsOf = (url: string, userId: string) =>
  HttpClient.get(`${url}/snapshots`).pipe(
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Array(Snapshot)))),
    Effect.map((snapshots) => snapshots[userId] ?? []),
  );

const Injections = Schema.Record(
  Schema.String,
  Schema.Array(
    Schema.Struct({
      injection: Schema.String,
      installedAt: Schema.Finite,
      firedAt: Schema.Finite.pipe(Schema.NullOr),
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
        Array.findFirst(installed, (injection) => injection.firedAt !== null),
        () => installed[0],
      );
    }),
  );

const attemptsReach = (input: { readonly url: string; readonly userId: string; readonly count: number }) =>
  attemptsOf(input.url, input.userId).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (attempts) => attempts.length >= input.count,
      times: 150,
    }),
  );

const snapshotOf = (input: {
  readonly taken: ReadonlyArray<Snapshot>;
  readonly attempt: number;
  readonly label: string;
}) =>
  Option.getOrUndefined(
    Array.findFirst(input.taken, (snapshot) => snapshot.attempt === input.attempt && snapshot.label === input.label),
  );

const snapshotTaken = (input: {
  readonly url: string;
  readonly userId: string;
  readonly attempt: number;
  readonly label: string;
}) =>
  snapshotsOf(input.url, input.userId).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (taken) => snapshotOf({ taken, attempt: input.attempt, label: input.label }) !== undefined,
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
const afterRepeatedSubmit = Effect.fnUntraced(function* (input: {
  readonly url: string;
  readonly userId: string;
  readonly recorded: number;
  readonly labels: ReadonlyArray<string>;
}) {
  const { client, target, receipt } = yield* submitted(input.url, input.userId);

  yield* injectionOf(input.url, input.userId).pipe(
    Effect.repeat({ schedule: Schedule.spaced("200 millis"), until: Predicate.isNotUndefined, times: 100 }),
  );

  const repeated = yield* client.Submit({ userId: target });

  const final = yield* aggregateStateOf(input.url, target).pipe(
    Effect.repeat({ schedule: Schedule.spaced("1 second"), until: Predicate.isTagged("Completed"), times: 150 }),
  );

  const attempts = yield* attemptsReach({ url: input.url, userId: input.userId, count: input.recorded });

  const snapshots = yield* snapshotTaken({
    url: input.url,
    userId: input.userId,
    attempt: 1,
    label: input.labels.at(-1) ?? "start",
  });

  const injected = yield* injectionOf(input.url, input.userId);
  const firedAt = injected?.firedAt ?? Infinity;

  yield* Effect.logInfo("Delivery fault").pipe(
    Effect.annotateLogs({ userId: input.userId, attempts, injected, snapshots }),
  );

  return {
    repeated: repeated.reply.state,
    state: final._tag,
    fired: injected?.firedAt !== null && injected?.firedAt !== undefined,
    afterFault: Function.pipe(
      attempts,
      Array.filter((attempt) => attempt.startedAt >= firedAt),
      Array.map((attempt) => attempt.outcome),
    ),
    submits: submitsOf([receipt, repeated]),
    inbox: Array.map(input.labels, (label) => ({
      label,
      ...inboxOf(snapshotOf({ taken: snapshots, attempt: 1, label }), [receipt, repeated]),
    })),
  };
});

// The hung receive never runs its transaction, so it writes no `seen:` marker. The repeated Submit's marker, with its
// row gone, shows the aggregate redelivered it and the policy took it. Workerd resets the policy 30 s into the hung
// receive's blockConcurrencyWhile, and the aggregate's call then fails; its next try takes a new stub and reaches the
// reset policy at once, because Pourover's @alchemy.run/cloudflare patch renews a stub after any failed call
// (docs/guides/rpc-stub-patch.md). Unpatched, `makeRpcStub` renews only after a placeholder reset, every try fails at
// once with the reset's error until Alchemy's transit retries run out, and the marker lands about 95 s after the
// fault, past this window (measured).
test(
  "aggregate outbox: a policy receive that hangs until workerd resets the policy is " +
    "redelivered without another Submit",
  Effect.gen(function* () {
    const { url } = yield* stack;

    const run = yield* afterRepeatedSubmit({
      url,
      userId: "u-outbox-overlap",
      recorded: 1,
      labels: ["30000 ms after the attempt"],
    });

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
  Schema.Struct({ installedAt: Schema.Finite, firedAt: Schema.Finite.pipe(Schema.NullOr) }),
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

// The in-process `ack-failed` cases (`apps/backend/test/support/InProcessCloudflare.test.ts`) own queue redelivery on
// its own; this case shows only that a hung View delivery arrives by either path (Alchemy's transit retry or Domain's
// queue retry).
test(
  "view outbox: a View's delivery that hangs until workerd resets its policy is " +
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
        until: (taken) => Array.some(taken, (take) => take.count === 2),
        times: 150,
      }),
    );

    const hang = yield* hangOf(viewsUrl, key);
    const firedAt = hang?.firedAt ?? Infinity;
    const second = Option.getOrUndefined(Array.findFirst(takes, (take) => take.count === 2));

    yield* Effect.logInfo("View outbox").pipe(
      Effect.annotateLogs({
        hang,
        takes: Array.map(takes, (take) => ({ ...take, afterFault: take.startedAt - firedAt })),
      }),
    );

    expect({
      fired: hang?.firedAt !== null && hang?.firedAt !== undefined,
      counts: Array.map(takes, (take) => take.count),
      // Nothing on the policy runs until workerd resets it, 30 seconds into the hung receive's blockConcurrencyWhile
      // (measured 29 989 ms), so a take this late is the redelivery, not the hung delivery.
      secondAfterTheReset: second !== undefined && second.startedAt - firedAt >= 25_000,
    }).toStrictEqual({ fired: true, counts: [1, 2], secondAfterTheReset: true });
  }).pipe(Effect.scoped),
  { timeout: 300_000 },
);

// Last, and alone: locally, aborting one policy instance also broke the account write running in another instance of
// that class (measured on workerd 1.20261012.1).
test(
  "crash: rows a policy committed before it crashed, ahead of their kick, reach the restarted instance",
  Effect.gen(function* () {
    const { url } = yield* stack;

    const run = yield* afterRepeatedSubmit({
      url,
      userId: "u-crash-staged",
      recorded: 2,
      labels: ["start", "1000 ms after the attempt"],
    });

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
