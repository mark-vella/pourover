import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { cloudflareDomainProviders } from "../../src/providers.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import { aggregateStateOf } from "./onboardingState.ts";
import QueueFaultsWorker, { QUEUE_FAULTS, lostAnswerUser } from "./queue-faults/worker.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: cloudflareDomainProviders,
  state: Alchemy.localState(),
  dev: true,
});

const stackName = "PouroverQueueFaults";

const WithFaults = Alchemy.Stack(
  stackName,
  { providers: cloudflareDomainProviders, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* QueueFaultsWorker;

    yield* worker.bind`${QUEUE_FAULTS}`({ bindings: [{ type: "plain_text", name: QUEUE_FAULTS, text: "on" }] });

    return { url: worker.url.as<string>() };
  }),
);

const WithoutFaults = Alchemy.Stack(
  stackName,
  { providers: cloudflareDomainProviders, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* QueueFaultsWorker;

    return { url: worker.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(WithFaults), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(WithFaults)), { timeout: 120_000 });

const OutboxSnapshot = Schema.Struct({
  at: Schema.Finite,
  rows: Schema.Array(Schema.String),
  receipts: Schema.Finite,
  lease: Schema.Unknown,
  callbacks: Schema.Array(Schema.Struct({ callback: Schema.String, version: Schema.String, runAt: Schema.Finite })),
  alarm: Schema.Finite.pipe(Schema.NullOr),
});

const Records = Schema.Struct({
  boot: Schema.String,
  writes: Schema.Record(
    Schema.String,
    Schema.Array(
      Schema.Struct({
        startedAt: Schema.Finite,
        held: Schema.Boolean,
        inbox: Schema.Struct({
          rows: Schema.Array(Schema.String),
          seen: Schema.Array(Schema.String),
          lease: Schema.Unknown,
        }),
      }),
    ),
  ),
  receives: Schema.Record(
    Schema.String,
    Schema.Array(
      Schema.Struct({
        at: Schema.Finite,
        seq: Schema.Finite,
        answer: Schema.Literals(["lost", "returned"]),
        outbox: OutboxSnapshot,
      }),
    ),
  ),
  completions: Schema.Record(Schema.String, OutboxSnapshot),
});

const recordsAt = (url: string) =>
  HttpClient.get(`${url}/records`).pipe(
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(Records)),
  );

const clientFor = Effect.fnUntraced(function* (url: string, userId: string) {
  const http = yield* HttpClient.HttpClient;
  const withCookie = HttpClient.mapRequest(http, HttpClientRequest.setHeader("cookie", `session=${userId}`));

  const protocol = yield* Layer.build(
    Domain.protocolHttp(url).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, withCookie))),
  );

  return yield* Effect.provideContext(ClientOnboardingApi.client, protocol);
});

const untilServed = { while: Predicate.isTagged("RpcClientError"), schedule: Schedule.spaced("1 second"), times: 30 };

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const profile = { displayName: "Sam", countryCode: "MT" } as const;

// Last: it replaces this stack's workerd process.
test(
  "lost answer: a delivery the policy committed but whose answer was lost is not staged again, and a new workerd " +
    "process over the same storage completes the workflow without another Submit",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const client = yield* clientFor(url, lostAnswerUser);
    const target = UserId.make(lostAnswerUser);

    yield* client.SaveProfile({ userId: target, profile }).pipe(Effect.retry(untilServed));
    yield* client.AcceptTerms({ userId: target });
    const submittedAt = yield* Clock.currentTimeMillis;
    yield* client.Submit({ userId: target });

    const before = yield* recordsAt(url).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("1 second"),
        until: (taken) => (taken.receives[lostAnswerUser]?.length ?? 0) >= 2,
        times: 40,
      }),
    );

    // The provider starts the replacement workerd before it stops this one (make-before-break in `serve`,
    // @alchemy.run/cloudflare src/Workers/LocalWorkerProvider.ts), so wait for a new process.
    const restarted = yield* deploy(WithoutFaults);

    const fresh = yield* recordsAt(restarted.url).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("500 millis"),
        until: (taken) => taken.boot !== before.boot,
        times: 60,
      }),
    );

    const restartedAt = yield* Clock.currentTimeMillis;
    const retained = yield* aggregateStateOf(restarted.url, target);

    const final = yield* aggregateStateOf(restarted.url, target).pipe(
      Effect.repeat({ schedule: Schedule.spaced("1 second"), until: Predicate.isTagged("Completed"), times: 150 }),
    );

    const completedAt = yield* Clock.currentTimeMillis;
    const after = yield* recordsAt(restarted.url);

    const [lost, returned] = before.receives[lostAnswerUser] ?? [];
    const [held] = before.writes[lostAnswerUser] ?? [];
    const resumed = after.writes[lostAnswerUser] ?? [];
    const heldLeaseExpiry = held?.inbox.lease;
    const seenKey = `seen:ClientOnboarding/${lostAnswerUser}:${lost?.seq}`;

    const firstWrites = before.writes[lostAnswerUser];

    const run = yield* encodeJson({
      submittedAt,
      restartedAfter: restartedAt - submittedAt,
      completedAfter: completedAt - submittedAt,
      before: { ...before, endedPass: null },
      after,
    });

    yield* Effect.logInfo("Lost answer").pipe(Effect.annotateLogs({ run }));

    expect({
      lostThenReturned: [lost?.answer, returned?.answer],
      sameDelivery: lost?.seq === returned?.seq,
      // beta.88 has no 10 s backstop: the aggregate's outbox row is redelivered by its callback's retry, 2 s after the
      // failed claim (`recoveryDelay`, alchemy src/Workers/Workerd/AlarmCallback.ts).
      returnedByTheRetry: (returned?.at ?? 0) - (lost?.at ?? Infinity) >= 2_000,
      outboxKeptTheRowUntilAnswered: [lost?.outbox.rows.length, returned?.outbox.rows.length],
      heldInTheFirstProcess:
        firstWrites === undefined
          ? undefined
          : Array.map(firstWrites, (write) => [write.held, write.inbox.rows.length]),
      heldSawItsReceive: held?.inbox.seen.includes(seenKey),
      newProcess: fresh.boot !== before.boot,
      newProcessStartedEmpty: fresh.writes,
      retained: retained._tag,
      state: final._tag,
      completedBeforeTheRecheck: completedAt - submittedAt < 119_000,
      resumedWrites: Array.map(resumed, (write) => [write.held, write.inbox.rows, write.inbox.seen.includes(seenKey)]),
      resumedAfterTheHeldLeaseExpiry:
        Predicate.isNumber(heldLeaseExpiry) && (resumed[0]?.startedAt ?? 0) >= heldLeaseExpiry,
      outboxAtCompletion: after.completions[lostAnswerUser]?.rows,
    }).toStrictEqual({
      lostThenReturned: ["lost", "returned"],
      sameDelivery: true,
      returnedByTheRetry: true,
      outboxKeptTheRowUntilAnswered: [1, 1],
      heldInTheFirstProcess: [[true, 1]],
      heldSawItsReceive: true,
      newProcess: true,
      newProcessStartedEmpty: {},
      retained: "Finishing",
      state: "Completed",
      completedBeforeTheRecheck: true,
      resumedWrites: [[false, [held?.inbox.rows[0]], true]],
      resumedAfterTheHeldLeaseExpiry: true,
      outboxAtCompletion: [],
    });
  }),
  { timeout: 360_000 },
);
