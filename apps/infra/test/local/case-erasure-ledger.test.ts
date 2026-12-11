import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Domain from "@alchemy.run/domain";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { expect } from "@effect/vitest";

import { ClientOnboardingState, toProgress } from "@pourover/onboarding/Client/ClientOnboardingState";
import * as ClientMaintenanceReapply from "@pourover/onboarding/ClientMaintenanceReapply";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import * as Scenario from "../Scenario.ts";
import * as LedgerDrill from "./case-erasure-ledger/worker.ts";

const providers = Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
  dev: true,
});

const Stack = Alchemy.Stack(
  "PouroverLedgerDrill",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* LedgerDrill.default;

    return { url: worker.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll(Scenario.destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

type ObservedRow = typeof ObservedRow.Type;

const ObservedRow = Schema.Struct({
  command: Schema.String,
  state: Schema.String,
  version: Schema.Int,
  events: Schema.Array(Schema.Int),
  receipts: Schema.Array(Schema.Int),
  scheduled: Schema.Array(Schema.String),
});

const Observed = Schema.Array(ObservedRow);

type LedgerEntry = typeof LedgerEntry.Type;

const LedgerEntry = Schema.Struct({ through: Schema.Int, mode: Schema.String, recordedAt: Schema.String });

const Entries = Schema.Array(LedgerEntry);

type Target = { readonly url: string; readonly userId: string };

type ObservedSnapshot = Omit<ObservedRow, "command">;

const getJson = <S extends Schema.Top>(url: string, schema: S) =>
  HttpClient.get(url).pipe(
    Effect.filterOrFail((response) => response.status === 200),
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
  );

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const reapplyRequest = (target: Target) =>
  encodeJson({ target: target.userId }).pipe(
    Effect.orDie,
    Effect.map((body) =>
      HttpClientRequest.post(`${target.url}${ClientMaintenanceReapply.CLIENT_MAINTENANCE_REAPPLY_PATH}`).pipe(
        HttpClientRequest.bearerToken(LedgerDrill.ledgerKey),
        HttpClientRequest.bodyText(body, "application/json"),
      ),
    ),
  );

const reapply = (target: Target) =>
  reapplyRequest(target).pipe(
    Effect.flatMap(HttpClient.execute),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(ClientMaintenanceReapply.ReapplyAnswer)),
  );

const clientFor = Effect.fnUntraced(function* (target: Target) {
  const http = yield* HttpClient.HttpClient;
  const withCookie = HttpClient.mapRequest(http, HttpClientRequest.setHeader("cookie", `session=${target.userId}`));

  const protocol = yield* Layer.build(
    Domain.protocolHttp(target.url).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, withCookie))),
  );

  return yield* Effect.provideContext(ClientOnboardingApi.client, protocol);
});

const untilReady = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.retry({ while: Predicate.isTagged("RpcClientError"), schedule: Schedule.spaced("1 second"), times: 30 }),
  );

const touch = Effect.fnUntraced(function* (target: Target) {
  const intruder = yield* clientFor({ url: target.url, userId: "u-led-intruder" });

  yield* intruder
    .StopReminders({ userId: UserId.make(target.userId) })
    .pipe(untilReady, Effect.flip, Effect.filterOrFail(Predicate.isTagged("OnboardingForbidden")));

  const observed = yield* getJson(`${target.url}/observed/${target.userId}`, Observed);
  const { command: _command, ...rows } = yield* Effect.fromOption(Array.last(observed));

  return rows;
});

const fixtureAction = (input: Target & { readonly action: string; readonly query: string }) =>
  HttpClient.get(`${input.url}/${input.action}/${input.userId}?${input.query}`).pipe(
    Effect.filterOrFail((response) => response.status === 204),
    Effect.andThen(touch({ url: input.url, userId: input.userId })),
  );

const restoreTo = (input: Target & { readonly point: string; readonly alarm?: "keep" | "drop" | undefined }) =>
  fixtureAction({
    url: input.url,
    userId: input.userId,
    action: "restore",
    query: `point=${input.point}&alarm=${input.alarm ?? "keep"}`,
  });

// Every command's observation stays in the fixture, so the first one that matches is found however late it is read.
const firstObserved = (input: Target & { readonly found: (row: ObservedRow) => boolean }) =>
  touch({ url: input.url, userId: input.userId }).pipe(
    Effect.andThen(getJson(`${input.url}/observed/${input.userId}`, Observed)),
    Effect.map(Array.findFirst(input.found)),
    Effect.repeat({ schedule: Schedule.spaced("500 millis"), until: Option.isSome }),
    Effect.flatMap(Effect.fromOption),
    Effect.timeout("60 seconds"),
  );

// The View's state once it has applied the aggregate's event at `version`, which lasts; the state alone can repeat an
// earlier one, as NotStarted after a case's first command, StopReminders.
const viewAt = Effect.fnUntraced(function* (input: Target & { readonly version: number }) {
  const client = yield* clientFor({ url: input.url, userId: input.userId });

  const stream = `ClientOnboarding/${input.userId}`;

  // beta.88's `atLeast` waits only for a write that exists, and answers at once for a version not yet committed
  // (`waitFor`, @alchemy.run/domain/src/Api.ts:744-750), so the read polls the View's position instead.
  const { state } = yield* client.ClientProgress.snapshot(UserId.make(input.userId)).pipe(
    untilReady,
    Effect.repeat({
      schedule: Schedule.spaced("250 millis"),
      until: (snapshot) =>
        snapshot.position !== null && snapshot.position.stream === stream && snapshot.position.seq >= input.version,
    }),
    Effect.timeout("60 seconds"),
  );

  return state;
});

const profile = { displayName: "Sam", countryCode: "MT" } as const;

const openCase = Effect.fnUntraced(function* (target: Target) {
  const client = yield* clientFor(target);
  const userId = UserId.make(target.userId);

  yield* client.StopReminders({ userId }).pipe(untilReady);
  yield* client.SaveProfile({ userId, profile });
  yield* client.AcceptTerms({ userId });
  yield* client.Submit({ userId });
});

const ledgerOf = (target: Target) => getJson(`${target.url}/ledger/${target.userId}`, Entries);

const throughs = (entries: ReadonlyArray<LedgerEntry>) => Array.map(entries, (entry) => entry.through);

const outcome = (entry: ClientMaintenanceReapply.ReapplyAnswer["reapplied"][number]) =>
  ClientMaintenanceReapply.ReapplyResult.match(entry.result, {
    Erased: (erased) => ({ result: "Erased", events: erased.counts.events }),
    ReExpired: (reExpired) => ({ result: "ReExpired", through: reExpired.through }),
    ReDeleted: (reDeleted) => ({ result: "ReDeleted", through: reDeleted.through }),
    NothingToErase: (nothing) => ({ result: "NothingToErase", version: nothing.version }),
    BehindUnhandled: (behind) => ({ result: "BehindUnhandled", version: behind.version, state: behind.state }),
    NotReapplied: () => ({ result: "NotReapplied" }),
  });

const outcomes = (answer: ClientMaintenanceReapply.ReapplyAnswer) =>
  Array.map(answer.reapplied, (entry) => ({ entry: entry.through, ...outcome(entry) }));

const settled = (rows: ObservedSnapshot) => ({
  ...rows,
  receipts: Array.dedupe(rows.receipts),
});

const startedOver = (version: number) => ({
  state: "NotStarted",
  version,
  events: [version],
  receipts: [version],
  scheduled: [],
});

const answered = (answer: ClientMaintenanceReapply.ReapplyAnswer) => ({
  version: answer.version,
  outcomes: outcomes(answer),
});

const handshakeAs = (userId: string) =>
  Layer.effect(
    Socket.WebSocketConstructor,
    Effect.gen(function* () {
      const open = yield* Socket.WebSocketConstructor;
      const withCookie: typeof open = (url) => open(url, { headers: { cookie: `session=${userId}` } });

      return withCookie;
    }),
  ).pipe(Layer.provide(NodeWS.layerWebSocketConstructor));

const watching = Effect.fnUntraced(function* (target: Target) {
  const http = yield* HttpClient.HttpClient;

  const protocol = yield* Layer.build(
    Domain.protocolWebSocket(target.url).pipe(
      Layer.provide([Layer.succeed(HttpClient.HttpClient, http), handshakeAs(target.userId)]),
    ),
  );

  const client = yield* Effect.provideContext(ClientOnboardingApi.client, protocol);
  const states = yield* Ref.make<ReadonlyArray<string>>([]);

  yield* client.ClientProgress.watch(UserId.make(target.userId)).pipe(
    Stream.map((snapshot) => (snapshot.state === null ? "not-started" : toProgress(snapshot.state).state)),
    Stream.runForEach((state) =>
      Ref.update(states, (shown) => (Option.contains(Array.last(shown), state) ? shown : Array.append(shown, state))),
    ),
    Effect.forkScoped,
  );

  return states;
});

const untilWatched = (states: Ref.Ref<ReadonlyArray<string>>, state: string) =>
  Ref.get(states).pipe(
    Effect.repeat({ schedule: Schedule.spaced("100 millis"), until: (shown) => shown.includes(state) }),
    Effect.timeout("20 seconds"),
  );

const firstLiveEvent = Effect.fnUntraced(function* (input: {
  readonly url: string;
  readonly target: string;
  readonly handshake: Layer.Layer<Socket.WebSocketConstructor>;
}) {
  const http = yield* HttpClient.HttpClient;

  const protocol = yield* Layer.build(
    Domain.protocolWebSocket(input.url).pipe(
      Layer.provide([Layer.succeed(HttpClient.HttpClient, http), input.handshake]),
    ),
  );

  const client = yield* Effect.provideContext(ClientOnboardingApi.client, protocol);

  return yield* client.ClientProgress.events(UserId.make(input.target)).pipe(
    Stream.take(1),
    Stream.runCollect,
    Effect.flip,
    Effect.timeout("20 seconds"),
  );
});

test(
  "refuses a live events read of a client's progress to another client and to no session",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const userId = "u-led-watched";
    const client = yield* clientFor({ url, userId });

    yield* client.StartOnboarding({ userId: UserId.make(userId) }).pipe(untilReady);

    const foreign = yield* firstLiveEvent({ url, target: userId, handshake: handshakeAs("u-led-intruder") });
    const anonymous = yield* firstLiveEvent({ url, target: userId, handshake: NodeWS.layerWebSocketConstructor });

    expect([foreign._tag, anonymous._tag]).toStrictEqual(["OnboardingForbidden", "Unauthorized"]);
  }),
  { timeout: 60_000 },
);

test(
  "(a) re-expires a workflow restored to before its case opened above every seen seq, so CaseErasure erases and confirms it",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const userId = "u-led-before-case";
    const target = { url, userId };

    yield* openCase(target);
    // The case's erase is confirmed by CaseErased at version 9.
    const erased = yield* viewAt({ ...target, version: 9 });
    const restored = yield* restoreTo({ ...target, point: "before-case" });
    const first = yield* reapply(target);
    const shown = yield* viewAt({ ...target, version: 11 });
    const after = yield* touch(target);
    const again = yield* reapply(target);
    const entries = yield* ledgerOf(target);

    expect({
      erased,
      restored: {
        state: restored.state,
        version: restored.version,
        events: restored.events,
        receipts: restored.receipts,
        caseTimers: Array.filter(restored.scheduled, (id) => Function.pipe(id, String.startsWith("case-"))),
        recheck: restored.scheduled.includes("recheck:4"),
      },
      first: answered(first),
      shown,
      after: settled(after),
      again: answered(again),
      entries: throughs(entries),
    }).toStrictEqual({
      erased: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
      restored: {
        state: "Finishing",
        version: 4,
        events: [1, 2, 3, 4],
        receipts: [1, 2, 3, 4],
        caseTimers: [],
        recheck: true,
      },
      first: { version: { before: 4, after: 9 }, outcomes: [{ entry: 8, result: "ReExpired", through: 10 }] },
      shown: ClientOnboardingState.cases.NotStarted.make({ reminders: "stopped" }),
      after: startedOver(11),
      again: {
        version: { before: 11, after: 11 },
        outcomes: [
          { entry: 8, result: "Erased", events: 0 },
          { entry: 10, result: "Erased", events: 0 },
        ],
      },
      entries: [8, 10],
    });
  }),
  { timeout: 120_000 },
);

test(
  "(a) a client restored to before its profile, who starts over and submits after reapply, reaches AccountWrite and Reminders",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const userId = "u-led-restart";
    const target = { url, userId };
    const id = UserId.make(userId);

    yield* openCase(target);
    yield* viewAt({ ...target, version: 9 });
    const restored = yield* restoreTo({ ...target, point: "before-profile" });
    const watched = yield* watching(target);
    yield* untilWatched(watched, "not-started");
    const first = yield* reapply(target);
    const client = yield* clientFor(target);
    yield* client.SaveProfile({ userId: id, profile });
    yield* client.AcceptTerms({ userId: id });
    yield* client.Submit({ userId: id });

    // The review timer fires 3 seconds after the case opens, so the timers are read from the first observation that holds
    // them, never from a later read.
    const submitted = yield* firstObserved({
      ...target,
      found: (row) => row.scheduled.includes("case-expire:13"),
    });

    const states = yield* untilWatched(watched, "finishing");

    expect({
      restored: { state: restored.state, version: restored.version, events: restored.events },
      first: answered(first),
      submitted: { state: submitted.state, events: submitted.events, scheduled: submitted.scheduled },
      states,
    }).toStrictEqual({
      restored: { state: "NotStarted", version: 1, events: [1] },
      first: { version: { before: 1, after: 9 }, outcomes: [{ entry: 8, result: "NothingToErase", version: 1 }] },
      submitted: {
        state: "Finishing",
        events: [1, 10, 11, 12, 13],
        scheduled: [
          "case-expire:13",
          "case-final:13",
          "case-review:13",
          "churn:10",
          "churn:11",
          "recheck:12",
          "remind:12h:10",
          "remind:12h:11",
          "remind:1m:10",
          "remind:1m:11",
          "remind:1w:10",
          "remind:1w:11",
        ],
      },
      states: ["not-started", "in-progress", "finishing"],
    });
  }).pipe(Effect.scoped),
  { timeout: 120_000 },
);

test(
  "deletes a ledger entry once its retention window has passed",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const userId = "u-led-expiry";
    const target = { url, userId };

    yield* HttpClient.get(`${url}/record/${userId}?through=3`);
    const entries = yield* ledgerOf(target);
    const entry = yield* Effect.fromOption(Array.head(entries));

    yield* ledgerOf(target).pipe(
      Effect.repeat({ schedule: Schedule.spaced("500 millis"), until: (held) => held.length === 0 }),
      Effect.timeout("37 seconds"),
    );

    const goneAt = yield* Clock.currentTimeMillis;
    const afterExpiry = yield* reapply(target);
    const heldFor = goneAt - DateTime.toEpochMillis(DateTime.makeUnsafe(entry.recordedAt));

    expect({
      atLeastWindow: heldFor >= 12_000,
      withinSlack: heldFor < 22_000,
      after: afterExpiry.reapplied,
    }).toStrictEqual({ atLeastWindow: true, withinSlack: true, after: [] });
  }),
  { timeout: 60_000 },
);
