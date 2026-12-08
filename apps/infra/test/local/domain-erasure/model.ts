import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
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
import * as Backfill from "@alchemy.run/domain/Backfill";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { type AggregateKit, type HandleInput, Platform, type PolicyStore } from "@alchemy.run/domain/Platform";

import type { ListingHolds, NamespaceCall } from "./probe.ts";

const LedgerId = Schema.String.pipe(Schema.brand("LedgerId"));

class Noted extends Domain.Event("Noted", { stuck: Schema.Boolean, steal: Schema.Boolean, drop: Schema.Boolean }) {}

class Filled extends Domain.Event("Filled", {}) {}

class Parked extends Domain.Event("Parked", {}) {}

class Closed extends Domain.Event("Closed", {}) {}

class Pinged extends Domain.Event("Pinged", {}) {}

class Tallied extends Domain.Event("Tallied", {}) {}

class Note extends Domain.Command("Note", {
  input: { ledgerId: LedgerId, stuck: Schema.Boolean, steal: Schema.Boolean, drop: Schema.Boolean },
  events: [Noted],
}) {}

class Fill extends Domain.Command("Fill", { input: { ledgerId: LedgerId }, events: [Filled] }) {}

class Park extends Domain.Command("Park", { input: { ledgerId: LedgerId }, events: [Parked] }) {}

class Close extends Domain.Command("Close", { input: { ledgerId: LedgerId }, events: [Closed] }) {}

class Ping extends Domain.Command("Ping", { input: { ledgerId: LedgerId }, events: [Pinged] }) {}

class Tally extends Domain.Command("Tally", { input: { ledgerId: LedgerId }, events: [Tallied] }) {}

class Refused extends Domain.Rejection("Refused", {}) {}

class Refuse extends Domain.Command("Refuse", { input: { ledgerId: LedgerId }, events: [], rejects: [Refused] }) {}

const LedgerState = Schema.TaggedUnion({ Open: {}, Closed: {} });

class Ledger extends Domain.Aggregate("Ledger", {
  id: LedgerId,
  state: LedgerState,
  initial: LedgerState.cases.Open.make({}),
  commands: [Note, Fill, Park, Close, Ping, Tally, Refuse],
  keyOf: (command) => command.ledgerId,
  decide: {
    Note: (_, { stuck, steal, drop }) => [Noted.make({ stuck, steal, drop })],
    Fill: () => [Filled.make({})],
    Park: () => [Parked.make({})],
    Close: () => [Closed.make({})],
    Ping: () => [Pinged.make({})],
    Tally: () => [Tallied.make({})],
    Refuse: () => Refused.make({}),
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

class Write extends Domain.Command("Write", {
  input: { trackerId: TrackerId, text: Schema.String },
  events: [Written],
}) {}

class ShutTracker extends Domain.Command("ShutTracker", { input: { trackerId: TrackerId }, events: [Shut] }) {}

class Flag extends Domain.Command("Flag", { input: { trackerId: TrackerId }, events: [Flagged] }) {}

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
  keyOf: (command) => command.trackerId,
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

const AccountId = Schema.String.pipe(Schema.brand("AccountId"));

class Removed extends Domain.Event("Removed", {}) {}

class Remove extends Domain.Command("Remove", { input: { accountId: AccountId }, events: [Removed] }) {}

const AccountState = Schema.TaggedUnion({ Active: {}, Removed: {} });

class Account extends Domain.Aggregate("Account", {
  id: AccountId,
  state: AccountState,
  initial: AccountState.cases.Active.make({}),
  commands: [Remove],
  keyOf: (command) => command.accountId,
  decide: { Remove: () => [Removed.make({})] },
  evolve: { Removed: () => AccountState.cases.Removed.make({}) },
}) {}

type InboxRun = { readonly seq: number; readonly inbox: ReadonlyArray<number>; readonly seen: ReadonlyArray<string> };

type Stored = {
  readonly version: number;
  readonly events: ReadonlyArray<number>;
  readonly receipts: ReadonlyArray<string>;
  readonly scheduled: ReadonlyArray<string>;
};

const runs: Record<string, globalThis.Array<InboxRun>> = {};

// The instances whose first delivery has planted another drain's lease: only that first run plants it.
const stolen = new Set<string>();

// The instances whose first delivery has deleted its drain's lease: only that first run deletes it.
const dropped = new Set<string>();

// When each delivery to Probe started, and until when the planted lease held the inbox, by instance.
const leases: Record<string, { planted: number | null; starts: globalThis.Array<number> }> = {};

// What each Eraser delivery's erase answered, by account.
const erasedBy: Record<string, globalThis.Array<string>> = {};

// How long the planted lease holds the inbox: the drain that took it in the test ends when it expires.
const STOLEN_LEASE_MS = 3_000;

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
      const startedAt = yield* Clock.currentTimeMillis;
      const lease = (leases[source.id] ??= { planted: null, starts: [] });

      lease.starts.push(startedAt);

      const [inbox, seen] = yield* Effect.promise(() =>
        Promise.all([native.list<{ readonly seq: number }>({ prefix: "inbox:" }), native.list({ prefix: "seen:" })]),
      );

      (runs[source.id] ??= []).push({
        seq: envelope.seq,
        inbox: Array.map(Array.fromIterable(inbox.values()), ({ seq }) => seq),
        seen: Array.fromIterable(seen.keys()),
      });

      // Another drain takes the inbox's lease while this delivery runs, as one does once a lease expires under a
      // slow delivery: the lease is a number, its expiry, which names its holder.
      if (event.steal && !stolen.has(source.id)) {
        stolen.add(source.id);
        const now = yield* Clock.currentTimeMillis;
        lease.planted = now + STOLEN_LEASE_MS;
        yield* Effect.promise(() => native.put("inbox-lease", now + STOLEN_LEASE_MS));
      }

      // Something deletes the inbox's lease while this delivery runs, without taking it.
      if (event.drop && !dropped.has(source.id)) {
        dropped.add(source.id);
        yield* Effect.promise(() => native.delete("inbox-lease"));
      }

      return yield* event.stuck ? Effect.die(new Error("fixture: a stuck event holds the inbox")) : Effect.void;
    }),
  ),
);

class Sink extends Domain.Policy("Sink", { from: Ledger, on: [Parked] }) {}

const SinkLive = Sink.toLayer(Effect.succeed(() => Effect.void));

class ArraySourced extends Domain.Policy("ArraySourced", { from: [Ledger], on: [Tallied] }) {}

const ArraySourcedLive = ArraySourced.toLayer(Effect.succeed(() => Effect.void));

// Erases its account from inside its own delivery: the erase's walk then calls back into this policy's object.
class Eraser extends Domain.Policy("Eraser", { from: Account, on: [Removed] }) {}

const EraserLive = Eraser.toLayer(
  Effect.gen(function* () {
    const erasure = yield* DomainCloudflare.DomainErasure;

    return Effect.fn(function* ({ source, envelope }) {
      const answered = yield* erasure
        .eraseHistory(Account.ref(source.id), {
          through: envelope.seq,
          cancelScheduledIds: [],
          unlistInState: "Removed",
        })
        .pipe(
          Effect.map(({ _tag }) => _tag),
          Effect.catchDefect((defect) => Effect.succeed(`died: ${globalThis.String(defect)}`)),
        );

      (erasedBy[source.id] ??= []).push(answered);
    });
  }),
);

class Erasures extends Domain.Model("Erasures", {
  aggregates: [Ledger, Tracker, Account],
  views: [TrackerProgress, Emitting],
  policies: [Probe, Sink, ArraySourced, Eraser],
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
  Erasures.layer(Layer.mergeAll(ProbeLive, SinkLive, ArraySourcedLive, EraserLive)).pipe(
    Layer.provideMerge(DomainCloudflare.layerErasure),
    Layer.provide(ObservedPlatform),
    Layer.provide(platform),
  );

type LedgerErasure<Request extends DomainCloudflare.EraseHistory<typeof Ledger>> = Request;

type _ClosedErases = LedgerErasure<{ through: 1; cancelAllScheduledInState: "Closed"; cancelScheduledIds: [] }>;

// @ts-expect-error -- not a Ledger state, so a misspelt tag cannot silently skip cancelling every job
type _MisspeltState = LedgerErasure<{ through: 1; cancelAllScheduledInState: "Closd"; cancelScheduledIds: [] }>;

/**
 * Every object of this model whose name could hold `id`, by route: beta.88 keeps them all in one class, `Erasures.Domain`,
 * each named `<route>/<key>` (`multiplexedName` in `@alchemy.run/domain/src/DurableObjects.ts`). A directory node is the
 * leaf an object lists itself at before any split (`Backfill.leafOf`), named here by the source whose subtree it is in.
 */
const objectsOf = (id: string) => {
  const stream = `${Ledger.aggregateName}/${id}`;
  const accountStream = `${Account.aggregateName}/${id}`;
  const policies = Array.map([Probe, Sink, ArraySourced], ({ policyName }) => `${policyName}Policy`);
  const eraser = `${Eraser.policyName}Policy`;

  const listed = [
    { source: Ledger.aggregateName, id },
    { source: Tracker.aggregateName, id },
    { source: Account.aggregateName, id },
    { source: TrackerProgress.viewName, id },
    { source: Emitting.viewName, id },
    ...Array.map(policies, (source) => ({ source, id: stream })),
    { source: eraser, id: accountStream },
  ];

  return [
    { route: "Erasures.LedgerAggregate", name: `Erasures.LedgerAggregate/${id}` },
    { route: "Erasures.TrackerAggregate", name: `Erasures.TrackerAggregate/${id}` },
    { route: "Erasures.AccountAggregate", name: `Erasures.AccountAggregate/${id}` },
    { route: "Erasures.TrackerProgressView", name: `Erasures.TrackerProgressView/${id}` },
    { route: "Erasures.EmittingView", name: `Erasures.EmittingView/${id}` },
    ...Array.map(policies, (policy) => ({ route: `Erasures.${policy}`, name: `Erasures.${policy}/${stream}` })),
    { route: `Erasures.${eraser}`, name: `Erasures.${eraser}/${accountStream}` },
    ...Array.map(listed, (ref) => ({
      route: `Erasures.DomainDirectory[${ref.source}]`,
      name: `Erasures.DomainDirectory/node:${Backfill.leafOf(ref)}`,
    })),
  ];
};

const Through = Schema.NumberFromString.pipe(Schema.check(Schema.isInt()));

const Outcome = Schema.Literals(["list", "fail", "stored-fail"]);

const trackerViewErasure = (url: URL, through: number): DomainCloudflare.EraseView<typeof TrackerProgress> =>
  url.searchParams.has("unlist") ? { through, unlistInState: "Shut" } : { through };

export const serve = Effect.fnUntraced(function* (calls: () => globalThis.Array<NamespaceCall>, holds: ListingHolds) {
  const ledgers = yield* Ledger;
  const trackers = yield* Tracker;
  const accounts = yield* Account;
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
      // A policy lists its object for an unkeyed source under the source's stream, `Ledger/<id>` unless `?policy=`
      // names another aggregate.
      const policySource = url.searchParams.get("policy");
      const held = policySource === null ? id : `${policySource === "" ? Ledger.aggregateName : policySource}/${id}`;

      switch (action) {
        case "note": {
          const receipt = yield* ledgers.send(
            Note.make({ ledgerId: id, stuck: arg === "stuck", steal: arg === "steal", drop: arg === "drop" }),
            options,
          );

          return yield* HttpServerResponse.json({ version: receipt.version });
        }

        case "remove": {
          const receipt = yield* accounts.send(Remove.make({ accountId: AccountId.make(raw ?? "") }), options);

          return yield* HttpServerResponse.json({ version: receipt.version });
        }

        case "erased-by":
          return yield* HttpServerResponse.json(erasedBy[id] ?? []);

        case "fill": {
          let version = 0;

          for (const index of Array.range(1, Number(arg))) {
            const receipt = yield* ledgers.send(Fill.make({ ledgerId: id }), { commandId: `fill:${index}` });
            version = receipt.version;
          }

          return yield* HttpServerResponse.json({ version });
        }

        case "park": {
          const receipt = yield* ledgers.send(Park.make({ ledgerId: id }), options);

          return yield* HttpServerResponse.json({ version: receipt.version });
        }

        case "close": {
          const receipt = yield* ledgers.send(Close.make({ ledgerId: id }), options);

          return yield* HttpServerResponse.json({ version: receipt.version });
        }

        case "tally": {
          const receipt = yield* ledgers.send(Tally.make({ ledgerId: id }), options);

          return yield* HttpServerResponse.json({ version: receipt.version });
        }

        case "refuse": {
          const refused = yield* ledgers
            .send(Refuse.make({ ledgerId: id }), options)
            .pipe(Effect.match({ onFailure: ({ _tag }) => _tag, onSuccess: () => "Accepted" }));

          return yield* HttpServerResponse.json({ refused });
        }

        case "schedule": {
          const now = yield* DateTime.now;
          yield* ledgers
            .schedule(Ping.make({ ledgerId: id }), { at: DateTime.add(now, { hours: 1 }), commandId: arg ?? "" })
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
          const receipt = yield* trackers.send(
            Write.make({ trackerId: TrackerId.make(raw ?? ""), text: arg ?? "" }),
            options,
          );

          return yield* HttpServerResponse.json({ version: receipt.version });
        }

        case "shut": {
          const receipt = yield* trackers.send(ShutTracker.make({ trackerId: TrackerId.make(raw ?? "") }), options);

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
          holds.arm(held);

          return yield* HttpServerResponse.json({ state: holds.stateOf(held) });

        case "holding":
          return yield* HttpServerResponse.json({ state: holds.stateOf(held) });

        case "unlists":
          return yield* HttpServerResponse.json({
            unlists: holds.unlistsOf({ source: url.searchParams.get("source") ?? Ledger.aggregateName, id: held }),
          });

        case "fail-unlist":
          holds.failNextUnlist({ source: url.searchParams.get("source") ?? Ledger.aggregateName, id: held });

          return yield* HttpServerResponse.json({ state: holds.stateOf(held) });

        case "release": {
          const outcome = yield* Schema.decodeUnknownEffect(Outcome)(arg).pipe(Effect.orDie);

          return yield* HttpServerResponse.json({ released: holds.release(held, outcome) });
        }

        case "objects": {
          const environment = yield* Cloudflare.Workers.WorkerEnvironment;
          const namespace: unknown = environment?.["Erasures.Domain"];

          if (!Predicate.hasProperty(namespace, "idFromName") || !Predicate.isFunction(namespace.idFromName)) {
            return yield* Effect.die(new Error("fixture: the Erasures.Domain class is not bound"));
          }

          const { idFromName } = namespace;

          // Local workerd names each object's SQLite file after its id (`.alchemy/local/<worker>-<class>/<id>.sqlite`).
          return yield* HttpServerResponse.json(
            Array.map(objectsOf(raw ?? ""), ({ route, name }) => ({
              route,
              file: `${globalThis.String(idFromName.call(namespace, name))}.sqlite`,
            })),
          );
        }

        case "stored":
          return yield* HttpServerResponse.json(stored[id] ?? null);

        case "runs":
          return yield* HttpServerResponse.json(runs[id] ?? []);

        case "lease":
          return yield* HttpServerResponse.json(leases[id] ?? { planted: null, starts: [] });

        default:
          return HttpServerResponse.empty({ status: 404 });
      }
    }).pipe(Effect.catchTag("CommandIdReused", Effect.die)),
  };
});
