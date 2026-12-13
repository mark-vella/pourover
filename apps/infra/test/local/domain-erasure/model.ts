import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import type * as HttpBody from "effect/http/HttpBody";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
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
    Note: (_, command) => [Noted.make({ stuck: command.stuck, steal: command.steal, drop: command.drop })],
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

type TrackerState = typeof TrackerState.Type;

const TrackerState = Schema.TaggedUnion({ Open: { latest: Schema.String }, Shut: {} });

const written = (state: TrackerState, event: Written): TrackerState =>
  Predicate.isTagged(state, "Open") ? TrackerState.cases.Open.make({ latest: event.text }) : state;

const shut = (): TrackerState => TrackerState.cases.Shut.make({});

class Tracker extends Domain.Aggregate("Tracker", {
  id: TrackerId,
  state: TrackerState,
  initial: TrackerState.cases.Open.make({ latest: "" }),
  commands: [Write, ShutTracker, Flag],
  keyOf: (command) => command.trackerId,
  decide: {
    Write: (_, command) => [Written.make({ text: command.text })],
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

const runs: globalThis.Record<string, globalThis.Array<InboxRun>> = {};

// The instances whose first delivery has planted another drain's lease: only that first run plants it.
const stolen = new Set<string>();

// The instances whose first delivery has deleted its drain's lease: only that first run deletes it.
const dropped = new Set<string>();

// When each delivery to Probe started, and until when the planted lease held the inbox, by instance.
const leases: globalThis.Record<string, { planted: number | null; starts: globalThis.Array<number> }> = {};

// What each Eraser delivery's erase answered, by account.
const erasedBy: globalThis.Record<string, globalThis.Array<string>> = {};

// How long the planted lease holds the inbox: the drain that took it in the test ends when it expires.
const STOLEN_LEASE_MS = 3_000;

const stored: globalThis.Record<string, Stored> = {};

const nativeStorage = Effect.flatMap(Effect.serviceOption(Cloudflare.DurableObjectState), (maybeState) =>
  Option.match(maybeState, {
    onNone: () => Effect.die(new Error("The fixture ran outside a Durable Object")),
    onSome: (found) => Effect.succeed(found.raw.storage),
  }),
);

const seqOf = (key: string) => {
  const start = Option.match(Function.pipe(key, String.lastIndexOf(":")), {
    onNone: () => 0,
    onSome: (at) => at + 1,
  });

  return Number(Function.pipe(key, String.slice(start)));
};

class Probe extends Domain.Policy("Probe", { from: Ledger, on: [Noted] }) {}

const ProbeLive = Probe.toLayer(
  Effect.succeed(
    Effect.fn(function* (input) {
      const native = yield* nativeStorage;
      const startedAt = yield* Clock.currentTimeMillis;
      const lease = (leases[input.source.id] ??= { planted: null, starts: [] });

      lease.starts.push(startedAt);

      const [inbox, seen] = yield* Effect.promise(() =>
        Promise.all([native.list<{ readonly seq: number }>({ prefix: "inbox:" }), native.list({ prefix: "seen:" })]),
      );

      (runs[input.source.id] ??= []).push({
        seq: input.envelope.seq,
        inbox: Function.pipe(
          inbox.values(),
          Array.fromIterable,
          Array.map((entry) => entry.seq),
        ),
        seen: Array.fromIterable(seen.keys()),
      });

      // Another drain takes the inbox's lease while this delivery runs, as one does once a lease expires under a
      // slow delivery: the lease is a number, its expiry, which names its holder.
      if (input.event.steal && !stolen.has(input.source.id)) {
        stolen.add(input.source.id);
        const now = yield* Clock.currentTimeMillis;
        lease.planted = now + STOLEN_LEASE_MS;
        yield* Effect.promise(() => native.put("inbox-lease", now + STOLEN_LEASE_MS));
      }

      // Something deletes the inbox's lease while this delivery runs, without taking it.
      if (input.event.drop && !dropped.has(input.source.id)) {
        dropped.add(input.source.id);
        yield* Effect.promise(() => native.delete("inbox-lease"));
      }

      return yield* input.event.stuck ? Effect.die(new Error("fixture: a stuck event holds the inbox")) : Effect.void;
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

    return Effect.fn(function* (input) {
      const answered = yield* erasure
        .eraseHistory(Account.ref(input.source.id), {
          through: input.envelope.seq,
          cancelScheduledIds: [],
          unlistInState: "Removed",
        })
        .pipe(
          Effect.map((result) => result._tag),
          Effect.catchDefect((defect) => Effect.succeed(`died: ${globalThis.String(defect)}`)),
        );

      (erasedBy[input.source.id] ??= []).push(answered);
    });
  }),
);

class Erasures extends Domain.Model("Erasures", {
  aggregates: [Ledger, Tracker, Account],
  views: [TrackerProgress, Emitting],
  policies: [Probe, Sink, ArraySourced, Eraser],
}) {}

const observedHandle = (kit: AggregateKit) => (input: HandleInput) =>
  Effect.gen(function* () {
    const native = yield* nativeStorage;

    const [events, receipts] = yield* Effect.promise(() =>
      Promise.all([native.list({ prefix: "event:" }), native.list({ prefix: "receipt:" })]),
    );

    const tables = native.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'alchemy_alarm_callbacks'")
      .toArray();

    const scheduled =
      tables.length === 0
        ? []
        : Array.map(
            native.sql
              .exec<{ id: string }>(
                "SELECT id FROM alchemy_alarm_callbacks WHERE callback = 'domain:schedule' ORDER BY id",
              )
              .toArray(),
            (row) => row.id,
          );

    stored[input.id] = {
      version: input.version,
      events: Function.pipe(events.keys(), Array.fromIterable, Array.map(seqOf)),
      receipts: Function.pipe(
        receipts.keys(),
        Array.fromIterable,
        Array.map((key) => Function.pipe(key, String.slice("receipt:".length))),
      ),
      scheduled,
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

/** Builds the Erasures model layer wired with erasure support, observed handles, and the given Durable Object platform. */
export const erasuresLive = <R>(platform: Layer.Layer<Platform, never, R>) =>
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
 * Lists every object of this model whose name could hold `id`, by route.
 *
 * Beta.88 keeps them all in one class, `Erasures.Domain`, each named `<route>/<key>` (`multiplexedName` in
 * `@alchemy.run/domain/src/DurableObjects.ts`). A directory node is the leaf an object lists itself at before any split
 * (`Backfill.leafOf`), named here by the source whose subtree it is in.
 */
const objectsOf = (id: string) => {
  const stream = `${Ledger.aggregateName}/${id}`;
  const accountStream = `${Account.aggregateName}/${id}`;
  const policies = Array.map([Probe, Sink, ArraySourced], (policy) => `${policy.policyName}Policy`);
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

const decodeThrough = Schema.decodeUnknownEffect(Schema.NumberFromString.pipe(Schema.check(Schema.isInt())));

const decodeOutcome = Schema.decodeUnknownEffect(Schema.Literals(["list", "fail", "stored-fail"]));

const trackerViewErasure = (url: URL, through: number): DomainCloudflare.EraseView<typeof TrackerProgress> =>
  url.searchParams.has("unlist") ? { through, unlistInState: "Shut" } : { through };

/** Builds the HTTP fetch handler for the local domain-erasure fixture Worker. */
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
      const policyAggregate = policySource === "" ? Ledger.aggregateName : policySource;
      const held = policyAggregate === null ? id : `${policyAggregate}/${id}`;

      const handlers: Readonly<
        globalThis.Record<
          string,
          () => Effect.Effect<
            HttpServerResponse.HttpServerResponse,
            Domain.CommandIdReused | HttpBody.HttpBodyError,
            Cloudflare.Workers.WorkerEnvironment
          >
        >
      > = {
        note: () =>
          ledgers
            .send(
              Note.make({ ledgerId: id, stuck: arg === "stuck", steal: arg === "steal", drop: arg === "drop" }),
              options,
            )
            .pipe(Effect.flatMap((receipt) => HttpServerResponse.json({ version: receipt.version }))),
        remove: () =>
          accounts
            .send(Remove.make({ accountId: AccountId.make(raw ?? "") }), options)
            .pipe(Effect.flatMap((receipt) => HttpServerResponse.json({ version: receipt.version }))),
        "erased-by": () => HttpServerResponse.json(erasedBy[id] ?? []),
        fill: Effect.fnUntraced(function* () {
          let version = 0;

          for (const index of Array.range(1, Number(arg))) {
            const receipt = yield* ledgers.send(Fill.make({ ledgerId: id }), { commandId: `fill:${index}` });
            version = receipt.version;
          }

          return yield* HttpServerResponse.json({ version });
        }),
        park: () =>
          ledgers
            .send(Park.make({ ledgerId: id }), options)
            .pipe(Effect.flatMap((receipt) => HttpServerResponse.json({ version: receipt.version }))),
        close: () =>
          ledgers
            .send(Close.make({ ledgerId: id }), options)
            .pipe(Effect.flatMap((receipt) => HttpServerResponse.json({ version: receipt.version }))),
        tally: () =>
          ledgers
            .send(Tally.make({ ledgerId: id }), options)
            .pipe(Effect.flatMap((receipt) => HttpServerResponse.json({ version: receipt.version }))),
        refuse: () =>
          ledgers.send(Refuse.make({ ledgerId: id }), options).pipe(
            Effect.match({ onFailure: (failure) => failure._tag, onSuccess: () => "Accepted" }),
            Effect.flatMap((refused) => HttpServerResponse.json({ refused })),
          ),
        schedule: Effect.fnUntraced(function* () {
          const now = yield* DateTime.now;
          yield* ledgers
            .schedule(Ping.make({ ledgerId: id }), { at: DateTime.add(now, { hours: 1 }), commandId: arg ?? "" })
            .pipe(Effect.orDie);

          return yield* HttpServerResponse.json({ scheduled: arg });
        }),
        erase: Effect.fnUntraced(function* () {
          const through = yield* decodeThrough(arg).pipe(Effect.orDie);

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
        }),
        purge: Effect.fnUntraced(function* () {
          const through = yield* decodeThrough(arg).pipe(Effect.orDie);
          const purged = yield* recordingCalls(erasure.purgeInbox(Probe, Ledger.ref(id), through));

          return yield* HttpServerResponse.json(purged);
        }),
        seen: () => recordingCalls(erasure.seenThrough(Ledger.ref(id))).pipe(Effect.flatMap(HttpServerResponse.json)),
        advance: Effect.fnUntraced(function* () {
          const to = yield* decodeThrough(arg).pipe(Effect.orDie);

          return yield* recordingCalls(erasure.advanceVersion(Ledger.ref(id), to)).pipe(
            Effect.flatMap(HttpServerResponse.json),
            Effect.catchDefect((defect) => HttpServerResponse.json({ died: globalThis.String(defect) })),
          );
        }),
        last: Effect.fnUntraced(function* () {
          const through = yield* decodeThrough(arg).pipe(Effect.orDie);

          return yield* erasure.lastEventThrough(Ledger.ref(id), through).pipe(
            Effect.map((last) =>
              Match.valueTags(last, {
                None: () => last,
                Stored: (storedLast) => {
                  const { event } = storedLast;

                  if (Predicate.isObject(event) && Predicate.isString(event._tag)) {
                    return { ...storedLast, event: event._tag };
                  }

                  // Throws as the decode this replaced did, so catchDefect below answers `died`.
                  throw new Error("The last stored event carries no string _tag");
                },
              }),
            ),
            Effect.flatMap(HttpServerResponse.json),
            Effect.catchDefect((defect) => HttpServerResponse.json({ died: globalThis.String(defect) })),
          );
        }),
        write: () =>
          trackers
            .send(Write.make({ trackerId: TrackerId.make(raw ?? ""), text: arg ?? "" }), options)
            .pipe(Effect.flatMap((receipt) => HttpServerResponse.json({ version: receipt.version }))),
        shut: () =>
          trackers
            .send(ShutTracker.make({ trackerId: TrackerId.make(raw ?? "") }), options)
            .pipe(Effect.flatMap((receipt) => HttpServerResponse.json({ version: receipt.version }))),
        progress: () =>
          progress.get(Tracker.ref(TrackerId.make(raw ?? ""))).pipe(
            Effect.orDie,
            Effect.flatMap((maybeShown) => HttpServerResponse.json({ state: Option.getOrNull(maybeShown) })),
          ),
        "tracker-erase": Effect.fnUntraced(function* () {
          const through = yield* decodeThrough(arg).pipe(Effect.orDie);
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
        }),
        "view-erase": Effect.fnUntraced(function* () {
          const through = yield* decodeThrough(arg).pipe(Effect.orDie);
          const source = Tracker.ref(TrackerId.make(raw ?? ""));

          const erased = url.searchParams.has("emitting")
            ? erasure.eraseView(Emitting, source, { through })
            : erasure.eraseView(TrackerProgress, source, trackerViewErasure(url, through));

          return yield* recordingCalls(erased).pipe(
            Effect.flatMap(HttpServerResponse.json),
            Effect.catchDefect((defect) => HttpServerResponse.json({ died: globalThis.String(defect) })),
          );
        }),
        "tracker-seen": () =>
          recordingCalls(erasure.seenThrough(Tracker.ref(TrackerId.make(raw ?? "")))).pipe(
            Effect.flatMap(HttpServerResponse.json),
          ),
        "tracker-advance": Effect.fnUntraced(function* () {
          const to = yield* decodeThrough(arg).pipe(Effect.orDie);

          return yield* recordingCalls(erasure.advanceVersion(Tracker.ref(TrackerId.make(raw ?? "")), to)).pipe(
            Effect.flatMap(HttpServerResponse.json),
          );
        }),
        "tracker-seed": () =>
          recordingCalls(erasure.seedView(TrackerProgress, Tracker.ref(TrackerId.make(raw ?? "")))).pipe(
            Effect.flatMap(HttpServerResponse.json),
            Effect.catchDefect((defect) => HttpServerResponse.json({ died: globalThis.String(defect) })),
          ),
        hold: () => {
          holds.arm(held);

          return HttpServerResponse.json({ state: holds.stateOf(held) });
        },
        holding: () => HttpServerResponse.json({ state: holds.stateOf(held) }),
        unlists: () =>
          HttpServerResponse.json({
            unlists: holds.unlistsOf({ source: url.searchParams.get("source") ?? Ledger.aggregateName, id: held }),
          }),
        "fail-unlist": () => {
          holds.failNextUnlist({ source: url.searchParams.get("source") ?? Ledger.aggregateName, id: held });

          return HttpServerResponse.json({ state: holds.stateOf(held) });
        },
        release: () =>
          decodeOutcome(arg).pipe(
            Effect.orDie,
            Effect.flatMap((outcome) => HttpServerResponse.json({ released: holds.release(held, outcome) })),
          ),
        objects: Effect.fnUntraced(function* () {
          const environment = yield* Cloudflare.Workers.WorkerEnvironment;
          const namespace: unknown = environment?.["Erasures.Domain"];

          if (!Predicate.hasProperty(namespace, "idFromName") || !Predicate.isFunction(namespace.idFromName)) {
            return yield* Effect.die(new Error("fixture: the Erasures.Domain class is not bound"));
          }

          const { idFromName } = namespace;

          // Local workerd names each object's SQLite file after its id (`.alchemy/local/<worker>-<class>/<id>.sqlite`).
          return yield* HttpServerResponse.json(
            Array.map(objectsOf(raw ?? ""), (item) => ({
              route: item.route,
              file: `${globalThis.String(idFromName.call(namespace, item.name))}.sqlite`,
            })),
          );
        }),
        stored: () => HttpServerResponse.json(stored[id] ?? null),
        runs: () => HttpServerResponse.json(runs[id] ?? []),
        lease: () => HttpServerResponse.json(leases[id] ?? { planted: null, starts: [] }),
      };

      return yield* Option.match(Record.get(handlers, action ?? ""), {
        onNone: () => Effect.succeed(HttpServerResponse.empty({ status: 404 })),
        onSome: (handle) => handle(),
      });
    }).pipe(Effect.catchTag("CommandIdReused", Effect.die)),
  };
});
