import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Domain from "@alchemy.run/domain";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import { REMINDER_OFFSETS, reminderOffsetsBinding } from "@pourover/backend/onboarding/recording/ReminderOffsets";
import { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import { Generation } from "@pourover/onboarding/Client/Generation";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { cloudflareDomainProviders } from "../../src/providers.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import ChurnExpiryWorker from "./churn-expiry/worker.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: cloudflareDomainProviders,
  state: Alchemy.localState(),
  dev: true,
});

const shortOffsets = { "12h": 1, "1w": 2, "1m": 3, churnGrace: 1, expireAfterChurn: 2 };

const Stack = Alchemy.Stack(
  "PouroverChurnExpiry",
  { providers: cloudflareDomainProviders, state: Alchemy.localState() },
  Effect.gen(function* () {
    const worker = yield* ChurnExpiryWorker;
    const offsets = yield* reminderOffsetsBinding(shortOffsets).pipe(Effect.orDie);

    yield* worker.bind`${REMINDER_OFFSETS}`({ bindings: [offsets] });

    return { url: worker.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

const HostErased = Schema.TaggedStruct("Erased", {
  counts: Schema.Struct({ events: Schema.Int, receipts: Schema.Int, outbox: Schema.Int, scheduled: Schema.Int }),
});

type StoredSnapshot = typeof StoredSnapshot.Type;

const StoredSnapshot = Schema.Struct({
  command: Schema.String,
  entries: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  scheduled: Schema.Array(Schema.String),
});

const getJson = <S extends Schema.Top>(url: string, schema: S) =>
  HttpClient.get(url).pipe(
    Effect.filterOrFail((response) => response.status === 200),
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
  );

const clientFor = Effect.fnUntraced(function* (url: string, userId: string) {
  const http = yield* HttpClient.HttpClient;
  const withCookie = HttpClient.mapRequest(http, HttpClientRequest.setHeader("cookie", `session=${userId}`));

  const protocol = yield* Layer.build(
    Domain.protocolHttp(url).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, withCookie))),
  );

  return yield* Effect.provideContext(ClientOnboardingApi.client, protocol);
});

const displayName = "Zephyrine";

const profile = { displayName, countryCode: "MT" } as const;

const untilTagged = <A, E, R>(read: Effect.Effect<A, E, R>, tag: string) =>
  read.pipe(
    Effect.repeat({ schedule: Schedule.spaced("250 millis"), until: Predicate.isTagged(tag) }),
    Effect.timeout("75 seconds"),
  );

const viewSnapshot = (snapshot: StoredSnapshot) => ({
  events: Function.pipe(
    snapshot.entries,
    Array.map(([key]) => key),
    Array.filter((key) => Function.pipe(key, String.startsWith("event:"))),
  ),
  holdsProfile: Array.some(snapshot.entries, ([, value]) => Function.pipe(value, String.includes(displayName))),
  scheduled: snapshot.scheduled,
});

const lastBefore = (snapshots: ReadonlyArray<StoredSnapshot>, command: string) =>
  Function.pipe(
    snapshots,
    Array.findLast((snapshot) => snapshot.command === command),
    Option.map(viewSnapshot),
  );

const decodeStoredMeta = Schema.decodeEffect(
  Schema.Struct({ state: ClientOnboardingState }).pipe(Schema.toCodecJson, Schema.fromJsonString),
);

// The aggregate's stored state as the snapshot's command began, before it decided.
const storedState = Effect.fnUntraced(function* (snapshot: StoredSnapshot) {
  const meta = yield* Effect.fromOption(Array.findFirst(snapshot.entries, ([key]) => key === "meta"));

  const { state } = yield* decodeStoredMeta(meta[1]);

  return state;
});

// The snapshots before the client's restart, and the first one after it. The restarted workflow churns 4 seconds after
// its start and expires 2 seconds later, so its state is read from the first command after the restart, which lasts.
const aroundRestart = Effect.fnUntraced(function* (snapshots: ReadonlyArray<StoredSnapshot>) {
  const restart = yield* Effect.fromOption(
    Array.findLastIndex(snapshots, (snapshot) => snapshot.command === "StartOnboarding"),
  );

  const afterRestart = yield* Effect.fromOption(Array.get(snapshots, restart + 1));

  return { beforeRestart: Array.take(snapshots, restart + 1), afterRestart };
});

const untilAfterRestart = (url: string, userId: string) =>
  getJson(`${url}/stored/${userId}`, Schema.Array(StoredSnapshot)).pipe(
    Effect.flatMap(aroundRestart),
    Effect.retry({ schedule: Schedule.spaced("250 millis") }),
    Effect.timeout("30 seconds"),
  );

const purges = Array.map(
  ["AccountWrite", "Reminders", "ReminderDelivery", "AccountCaseRetention", "AccountCaseAlerts"],
  (policy) => ({ call: `purgeInbox ${policy}`, result: { purged: 0 } }),
);

test(
  "arms the expiry at the churn, erases the profile from storage after the period, and lets the client start again",
  Effect.gen(function* () {
    const { url } = yield* stack;
    const userId = "u-churn-zeph";
    const target = UserId.make(userId);
    const client = yield* clientFor(url, userId);

    yield* client
      .SaveProfile({ userId: target, profile })
      .pipe(
        Effect.retry({ while: Predicate.isTagged("RpcClientError"), schedule: Schedule.spaced("1 second"), times: 30 }),
      );

    // Churned lasts only `expireAfterChurn`, 2 seconds, so a read can miss it; the state the expiry fired on is read
    // from storage below. The View reads null until it applies the profile, so NotStarted follows the expiry.
    const expired = yield* untilTagged(client.ClientProgress.get(target), "NotStarted");

    const erasures = yield* getJson(
      `${url}/erasures/${userId}`,
      Schema.Array(Schema.Struct({ call: Schema.String, result: Schema.Json })),
    ).pipe(
      Effect.repeat({ schedule: Schedule.spaced("500 millis"), until: (erased) => erased.length >= 6 }),
      Effect.timeout("60 seconds"),
    );

    const restarted = yield* client.StartOnboarding({ userId: target });
    const { beforeRestart, afterRestart } = yield* untilAfterRestart(url, userId);
    const state = yield* storedState(afterRestart);

    const expiry = yield* Effect.fromOption(
      Array.findLast(beforeRestart, (snapshot) => snapshot.command === "ExpireWorkflow"),
    );

    const churned = yield* storedState(expiry);

    expect({
      churned: Predicate.isTagged(churned, "Churned") ? churned.resume : churned,
      expired,
      erasures,
      expiryBeforeChurn: Function.pipe(
        lastBefore(beforeRestart, "ChurnClient"),
        Option.map((snapshot) =>
          Array.filter(snapshot.scheduled, (id) => Function.pipe(id, String.startsWith("expire:"))),
        ),
      ),
      beforeExpiry: lastBefore(beforeRestart, "ExpireWorkflow"),
      atRestart: lastBefore(beforeRestart, "StartOnboarding"),
      restarted: [restarted.reply.state, restarted.reply.next],
      state: Predicate.isTagged(state, "NeedsProfile")
        ? { reminders: state.reminders, generation: state.generation }
        : state,
    }).toStrictEqual({
      churned: ClientOnboardingState.cases.NeedsTerms.make({
        profile,
        generation: Generation.make(1),
        reminders: "active",
      }),
      expired: ClientOnboardingState.cases.NotStarted.make({ reminders: "active" }),
      erasures: [
        {
          call: "eraseHistory",
          result: HostErased.make({ counts: { events: 6, receipts: 6, outbox: 0, scheduled: 0 } }),
        },
        ...purges,
      ],
      expiryBeforeChurn: Option.some([]),
      beforeExpiry: Option.some({
        events: [
          "event:000000000001",
          "event:000000000002",
          "event:000000000003",
          "event:000000000004",
          "event:000000000005",
        ],
        holdsProfile: true,
        scheduled: ["expire:1"],
      }),
      atRestart: Option.some({ events: [], holdsProfile: false, scheduled: [] }),
      restarted: ["in-progress", ["profile"]],
      state: { reminders: "active", generation: 7 },
    });
  }),
  { timeout: 240_000 },
);
