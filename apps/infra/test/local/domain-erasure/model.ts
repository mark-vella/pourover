import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Domain from "@alchemy.run/domain";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { type AggregateKit, type HandleInput, Platform, type PolicyStore } from "@alchemy.run/domain/Platform";

import type { ListingHolds, NamespaceCall } from "./probe.ts";

const LedgerId = Schema.String.pipe(Schema.brand("LedgerId"));

class Noted extends Domain.Event("Noted", { stuck: Schema.Boolean }) {}

class Filled extends Domain.Event("Filled", {}) {}

class Parked extends Domain.Event("Parked", {}) {}

class Closed extends Domain.Event("Closed", {}) {}

class Pinged extends Domain.Event("Pinged", {}) {}

class Tallied extends Domain.Event("Tallied", {}) {}

class Note extends Domain.Command("Note", { target: LedgerId, input: { stuck: Schema.Boolean }, events: [Noted] }) {}

class Fill extends Domain.Command("Fill", { target: LedgerId, events: [Filled] }) {}

class Park extends Domain.Command("Park", { target: LedgerId, events: [Parked] }) {}

class Close extends Domain.Command("Close", { target: LedgerId, events: [Closed] }) {}

class Ping extends Domain.Command("Ping", { target: LedgerId, events: [Pinged] }) {}

class Tally extends Domain.Command("Tally", { target: LedgerId, events: [Tallied] }) {}

const LedgerState = Schema.TaggedUnion({ Open: {}, Closed: {} });

class Ledger extends Domain.Aggregate("Ledger", {
  id: LedgerId,
  state: LedgerState,
  initial: LedgerState.cases.Open.make({}),
  commands: [Note, Fill, Park, Close, Ping, Tally],
  decide: {
    Note: (_, { stuck }) => [Noted.make({ stuck })],
    Fill: () => [Filled.make({})],
    Park: () => [Parked.make({})],
    Close: () => [Closed.make({})],
    Ping: () => [Pinged.make({})],
    Tally: () => [Tallied.make({})],
  },
  evolve: {
    Noted: (state) => state,
    Filled: (state) => state,
    Parked: (state) => state,
    Closed: () => LedgerState.cases.Closed.make({}),
    Pinged: (state) => state,
    Tallied: (state) => state,
  },
}) {}

const TrackerId = Schema.String.pipe(Schema.brand("TrackerId"));

class Written extends Domain.Event("Written", { text: Schema.String }) {}

class Shut extends Domain.Event("Shut", {}) {}

class Flagged extends Domain.Event("Flagged", {}) {}

class Write extends Domain.Command("Write", { target: TrackerId, input: { text: Schema.String }, events: [Written] }) {}

class ShutTracker extends Domain.Command("ShutTracker", { target: TrackerId, events: [Shut] }) {}

class Flag extends Domain.Command("Flag", { target: TrackerId, events: [Flagged] }) {}

const TrackerState = Schema.TaggedUnion({ Open: { latest: Schema.String }, Shut: {} });

type TrackerState = typeof TrackerState.Type;

const written = (state: TrackerState, { text }: Written): TrackerState =>
  Predicate.isTagged(state, "Open") ? TrackerState.cases.Open.make({ latest: text }) : state;

const shut = (): TrackerState => TrackerState.cases.Shut.make({});

class Tracker extends Domain.Aggregate("Tracker", {
  id: TrackerId,
  state: TrackerState,
  initial: TrackerState.cases.Open.make({ latest: "" }),
  commands: [Write, ShutTracker, Flag],
  decide: {
    Write: (_, { text }) => [Written.make({ text })],
    ShutTracker: () => [Shut.make({})],
    Flag: () => [Flagged.make({})],
  },
  evolve: { Written: written, Shut: shut, Flagged: (state) => state },
}) {}

class TrackerProgress extends Domain.View("TrackerProgress", {
  from: [Tracker],
  key: Tracker,
  state: TrackerState,
  initial: TrackerState.cases.Open.make({ latest: "" }),
  events: [],
  evolve: { Written: written, Shut: shut },
}) {}

class Emitting extends Domain.View("Emitting", {
  from: [Tracker],
  key: Tracker,
  state: TrackerState,
  initial: TrackerState.cases.Open.make({ latest: "" }),
  evolve: { Flagged: (state) => state },
}) {}

type InboxRun = { readonly seq: number; readonly inbox: ReadonlyArray<number>; readonly seen: ReadonlyArray<string> };

type Stored = {
  readonly version: number;
  readonly events: ReadonlyArray<number>;
  readonly receipts: ReadonlyArray<string>;
  readonly scheduled: ReadonlyArray<string>;
};

const runs: Record<string, globalThis.Array<InboxRun>> = {};

const stored: Record<string, Stored> = {};

const nativeStorage = Effect.flatMap(Effect.serviceOption(Cloudflare.DurableObjectState), (state) =>
  Option.match(state, {
    onNone: () => Effect.die(new Error("The fixture ran outside a Durable Object")),
    onSome: (found) => Effect.succeed(found.raw.storage),
  }),
);

const seqOf = (key: string) =>
  Number(String.slice(Option.match(String.lastIndexOf(":")(key), { onNone: () => 0, onSome: (at) => at + 1 }))(key));

class Probe extends Domain.Policy("Probe", { from: Ledger, on: [Noted] }) {}

const ProbeLive = Probe.toLayer(
  Effect.succeed(
    Effect.fn(function* ({ source, event, envelope }) {
      const native = yield* nativeStorage;

      const [inbox, seen] = yield* Effect.promise(() =>
        Promise.all([native.list<{ readonly seq: number }>({ prefix: "inbox:" }), native.list({ prefix: "seen:" })]),
      );

      (runs[source.id] ??= []).push({
        seq: envelope.seq,
        inbox: Array.map(Array.fromIterable(inbox.values()), ({ seq }) => seq),
        seen: Array.fromIterable(seen.keys()),
      });

      return yield* event.stuck ? Effect.die(new Error("fixture: a stuck event holds the inbox")) : Effect.void;
    }),
  ),
);

class Sink extends Domain.Policy("Sink", { from: Ledger, on: [Parked] }) {}

const SinkLive = Sink.toLayer(Effect.succeed(() => Effect.void));

class ArraySourced extends Domain.Policy("ArraySourced", { from: [Ledger], on: [Tallied] }) {}

const ArraySourcedLive = ArraySourced.toLayer(Effect.succeed(() => Effect.void));

class Erasures extends Domain.Model("Erasures", {
  aggregates: [Ledger, Tracker],
  views: [TrackerProgress, Emitting],
  policies: [Probe, Sink, ArraySourced],
}) {}

const scheduledIds = (native: Cloudflare.DurableObjectState["Service"]["raw"]["storage"]) => {
  const tables = native.sql
    .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'alchemy_alarm_callbacks'")
    .toArray();

  return tables.length === 0
    ? []
    : Array.map(
        native.sql
          .exec<{ id: string }>("SELECT id FROM alchemy_alarm_callbacks WHERE callback = 'domain:schedule' ORDER BY id")
          .toArray(),
        ({ id }) => id,
      );
};

const observedHandle = (kit: AggregateKit) => (input: HandleInput) =>
  Effect.gen(function* () {
    const native = yield* nativeStorage;

    const [events, receipts] = yield* Effect.promise(() =>
      Promise.all([native.list({ prefix: "event:" }), native.list({ prefix: "receipt:" })]),
    );

    stored[input.id] = {
      version: input.version,
      events: Array.map(Array.fromIterable(events.keys()), seqOf),
      receipts: Array.map(Array.fromIterable(receipts.keys()), (key) => String.slice("receipt:".length)(key)),
      scheduled: scheduledIds(native),
    };

    return yield* kit.handle(input);
  });

const refusing: PolicyStore = { receive: () => Effect.die(new Error("fixture: Sink refuses every delivery")) };

const ObservedPlatform = Layer.effect(
  Platform,
  Effect.gen(function* () {
    const platform = yield* Platform;

    return Platform.of({
      ...platform,
      model: (model) =>
        Effect.map(platform.model(model), (host) => ({
          ...host,
          aggregate: (aggregate, kit) => host.aggregate(aggregate, { ...kit, handle: observedHandle(kit) }),
          policy: (policy, kit) =>
            policy.policyName === Sink.policyName
              ? Effect.as(host.policy(policy, kit), refusing)
              : host.policy(policy, kit),
        })),
    });
  }),
);

export const erasuresLive = (platform: ReturnType<typeof DomainCloudflare.layerDurableObjects>) =>
  Layer.merge(
    Erasures.layer(Layer.mergeAll(ProbeLive, SinkLive, ArraySourcedLive)),
    DomainCloudflare.layerErasure,
  ).pipe(Layer.provide(ObservedPlatform), Layer.provide(platform));

type LedgerErasure<Request extends DomainCloudflare.EraseHistory<typeof Ledger>> = Request;

type _ClosedErases = LedgerErasure<{ through: 1; cancelAllScheduledInState: "Closed"; cancelScheduledIds: [] }>;

// @ts-expect-error -- not a Ledger state, so a misspelt tag cannot silently skip cancelling every job
type _MisspeltState = LedgerErasure<{ through: 1; cancelAllScheduledInState: "Closd"; cancelScheduledIds: [] }>;

const Through = Schema.NumberFromString.pipe(Schema.check(Schema.isInt()));

const Outcome = Schema.Literals(["list", "fail"]);

const trackerViewErasure = (url: URL, through: number): DomainCloudflare.EraseView<typeof TrackerProgress> =>
  url.searchParams.has("unlist") ? { through, unlistInState: "Shut" } : { through };

export const serve = Effect.fnUntraced(function* (calls: () => globalThis.Array<NamespaceCall>, holds: ListingHolds) {
  const ledgers = yield* Ledger;
  const trackers = yield* Tracker;
  const progress = yield* TrackerProgress;
  const erasure = yield* DomainCloudflare.DomainErasure;

  const recordingCalls = Effect.fnUntraced(function* <A, E, R>(effect: Effect.Effect<A, E, R>) {
    calls().length = 0;

    const result = yield* effect;

    return { result, calls: [...calls()] };
  });

  return {
    fetch: Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = new URL(request.url, "http://localhost");
      const [, action, raw, arg] = String.split(url.pathname, "/");
      const id = LedgerId.make(raw ?? "");
      const commandId = url.searchParams.get("commandId") ?? undefined;
      const options = commandId === undefined ? undefined : { commandId };

      switch (action) {
        case "note": {
          const receipt = yield* ledgers.send(id, Note.make({ stuck: arg === "stuck" }), options);

          return yield* HttpServerResponse.json({ version: receipt.version });
        }

        case "fill": {
          let version = 0;

          for (const index of Array.range(1, Number(arg))) {
            const receipt = yield* ledgers.send(id, Fill.make({}), { commandId: `fill:${index}` });
            version = receipt.version;
          }

          return yield* HttpServerResponse.json({ version });
        }

        case "park": {
          const receipt = yield* ledgers.send(id, Park.make({}), options);

          return yield* HttpServerResponse.json({ version: receipt.version });
        }

        case "close": {
          const receipt = yield* ledgers.send(id, Close.make({}), options);

          return yield* HttpServerResponse.json({ version: receipt.version });
        }

        case "tally": {
          const receipt = yield* ledgers.send(id, Tally.make({}), options);

          return yield* HttpServerResponse.json({ version: receipt.version });
        }

        case "schedule": {
          const now = yield* DateTime.now;
          yield* ledgers
            .schedule(id, Ping.make({}), { at: DateTime.add(now, { hours: 1 }), commandId: arg ?? "" })
            .pipe(Effect.orDie);

          return yield* HttpServerResponse.json({ scheduled: arg });
        }

        case "erase": {
          const through = yield* Schema.decodeUnknownEffect(Through)(arg).pipe(Effect.orDie);

          const history: DomainCloudflare.EraseHistory<typeof Ledger> = {
            through,
            cancelAllScheduledInState: "Closed",
            cancelScheduledIds: url.searchParams.getAll("cancel"),
          };

          return yield* recordingCalls(
            erasure.eraseHistory(
              Ledger.ref(id),
              url.searchParams.has("unlist") ? { ...history, unlistInState: "Closed" } : history,
            ),
          ).pipe(
            Effect.flatMap(HttpServerResponse.json),
            Effect.catchDefect((defect) => HttpServerResponse.json({ died: globalThis.String(defect) })),
          );
        }

        case "purge": {
          const through = yield* Schema.decodeUnknownEffect(Through)(arg).pipe(Effect.orDie);
          const purged = yield* recordingCalls(erasure.purgeInbox(Probe, Ledger.ref(id), through));

          return yield* HttpServerResponse.json(purged);
        }

        case "seen":
          return yield* recordingCalls(erasure.seenThrough(Ledger.ref(id))).pipe(
            Effect.flatMap(HttpServerResponse.json),
          );

        case "advance": {
          const to = yield* Schema.decodeUnknownEffect(Through)(arg).pipe(Effect.orDie);

          return yield* recordingCalls(erasure.advanceVersion(Ledger.ref(id), to)).pipe(
            Effect.flatMap(HttpServerResponse.json),
            Effect.catchDefect((defect) => HttpServerResponse.json({ died: globalThis.String(defect) })),
          );
        }

        case "last": {
          const through = yield* Schema.decodeUnknownEffect(Through)(arg).pipe(Effect.orDie);

          return yield* erasure.lastEventThrough(Ledger.ref(id), through).pipe(
            Effect.map((last) => {
              if (!Predicate.isTagged(last, "Stored")) {
                return last;
              }

              const { event } = last;

              if (Predicate.isObject(event) && Predicate.isString(event._tag)) {
                return { ...last, event: event._tag };
              }

              // Throws as the decode this replaced did, so catchDefect below answers `died`.
              throw new Error("The last stored event carries no string _tag");
            }),
            Effect.flatMap(HttpServerResponse.json),
            Effect.catchDefect((defect) => HttpServerResponse.json({ died: globalThis.String(defect) })),
          );
        }

        case "write": {
          const receipt = yield* trackers.send(TrackerId.make(raw ?? ""), Write.make({ text: arg ?? "" }), options);

          return yield* HttpServerResponse.json({ version: receipt.version });
        }

        case "shut": {
          const receipt = yield* trackers.send(TrackerId.make(raw ?? ""), ShutTracker.make({}), options);

          return yield* HttpServerResponse.json({ version: receipt.version });
        }

        case "progress": {
          const shown = yield* progress.get(Tracker.ref(TrackerId.make(raw ?? ""))).pipe(Effect.orDie);

          return yield* HttpServerResponse.json({ state: Option.getOrNull(shown) });
        }

        case "tracker-erase": {
          const through = yield* Schema.decodeUnknownEffect(Through)(arg).pipe(Effect.orDie);
          const source = Tracker.ref(TrackerId.make(raw ?? ""));

          return yield* recordingCalls(
            Effect.gen(function* () {
              const history = yield* erasure.eraseHistory(
                source,
                url.searchParams.has("unlist")
                  ? { through, cancelScheduledIds: [], unlistInState: "Shut" }
                  : { through, cancelScheduledIds: [] },
              );

              const view = yield* erasure.eraseView(TrackerProgress, source, trackerViewErasure(url, through));

              return { history, view };
            }),
          ).pipe(Effect.flatMap(HttpServerResponse.json));
        }

        case "view-erase": {
          const through = yield* Schema.decodeUnknownEffect(Through)(arg).pipe(Effect.orDie);
          const source = Tracker.ref(TrackerId.make(raw ?? ""));

          const erased = url.searchParams.has("emitting")
            ? erasure.eraseView(Emitting, source, { through })
            : erasure.eraseView(TrackerProgress, source, trackerViewErasure(url, through));

          return yield* recordingCalls(erased).pipe(
            Effect.flatMap(HttpServerResponse.json),
            Effect.catchDefect((defect) => HttpServerResponse.json({ died: globalThis.String(defect) })),
          );
        }

        case "tracker-seen":
          return yield* recordingCalls(erasure.seenThrough(Tracker.ref(TrackerId.make(raw ?? "")))).pipe(
            Effect.flatMap(HttpServerResponse.json),
          );

        case "tracker-advance": {
          const to = yield* Schema.decodeUnknownEffect(Through)(arg).pipe(Effect.orDie);

          return yield* recordingCalls(erasure.advanceVersion(Tracker.ref(TrackerId.make(raw ?? "")), to)).pipe(
            Effect.flatMap(HttpServerResponse.json),
          );
        }

        case "tracker-seed":
          return yield* recordingCalls(erasure.seedView(TrackerProgress, Tracker.ref(TrackerId.make(raw ?? "")))).pipe(
            Effect.flatMap(HttpServerResponse.json),
            Effect.catchDefect((defect) => HttpServerResponse.json({ died: globalThis.String(defect) })),
          );

        case "hold":
          holds.arm(id);

          return yield* HttpServerResponse.json({ state: holds.stateOf(id) });

        case "holding":
          return yield* HttpServerResponse.json({ state: holds.stateOf(id) });

        case "release": {
          const outcome = yield* Schema.decodeUnknownEffect(Outcome)(arg).pipe(Effect.orDie);

          return yield* HttpServerResponse.json({ released: holds.release(id, outcome) });
        }

        case "stored":
          return yield* HttpServerResponse.json(stored[id] ?? null);

        case "runs":
          return yield* HttpServerResponse.json(runs[id] ?? []);

        default:
          return HttpServerResponse.empty({ status: 404 });
      }
    }),
  };
});
