import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as Activity from "effect/workflow/Activity";

import * as Domain from "@alchemy.run/domain";

import type { NamespaceCall } from "./probe.ts";

// Adapted from alchemy-run/alchemy 5959edd3, packages/integration-tests/test/Cloudflare/Domain/fixtures/counter-model.ts
// (Apache-2.0).

/** Branded identifier for a Counter aggregate instance in the jurisdiction and placement tests. */
export const CounterId = Schema.String.pipe(Schema.brand("CounterId"));

class Incremented extends Domain.Event("Incremented", { by: Schema.Int }) {}

class Increment extends Domain.Command("Increment", {
  input: { counterId: CounterId, by: Schema.Int },
  events: [Incremented],
  reply: { total: Schema.Int },
}) {}

class Counter extends Domain.Aggregate("Counter", {
  id: CounterId,
  state: Schema.Struct({ total: Schema.Int }),
  initial: { total: 0 },
  commands: [Increment],
  keyOf: (command) => command.counterId,
  decide: {
    Increment: (_, command) => [Incremented.make({ by: command.by })],
  },
  evolve: {
    Incremented: (state, event) => ({ total: state.total + event.by }),
  },
  reply: { Increment: (state) => ({ total: state.total }) },
}) {}

class Mirrored extends Domain.Event("Mirrored", { by: Schema.Int }) {}

class Mirror extends Domain.Command("Mirror", {
  input: { counterId: CounterId, by: Schema.Int },
  events: [Mirrored],
}) {}

class Touch extends Domain.Command("Touch", {
  input: { counterId: CounterId },
  events: [],
  reply: { total: Schema.Int },
}) {}

/**
 * Aggregate mirroring increments dispatched by the MirrorFirst saga.
 *
 * @public -- domain-placement/entry.ts declares EchoApi over it, whose emitted declaration names it.
 */
export class Echo extends Domain.Aggregate("Echo", {
  id: CounterId,
  state: Schema.Struct({ total: Schema.Int }),
  initial: { total: 0 },
  commands: [Mirror, Touch],
  keyOf: (command) => command.counterId,
  decide: {
    Mirror: (_, command) => [Mirrored.make({ by: command.by })],
    Touch: () => [],
  },
  evolve: {
    Mirrored: (state, event) => ({ total: state.total + event.by }),
  },
  reply: { Touch: (state) => ({ total: state.total }) },
}) {}

class Rang extends Domain.Event("Rang", {}) {}

class Ring extends Domain.Command("Ring", { input: { counterId: CounterId }, events: [Rang] }) {}

class Timer extends Domain.Aggregate("Timer", {
  id: CounterId,
  state: Schema.Struct({ rings: Schema.Int }),
  initial: { rings: 0 },
  commands: [Ring],
  keyOf: (command) => command.counterId,
  decide: { Ring: () => [Rang.make({})] },
  evolve: { Rang: (state) => ({ rings: state.rings + 1 }) },
}) {}

/**
 * View tracking the running total of a Counter aggregate.
 *
 * @public -- domain-placement/entry.ts serves CountersApi, whose emitted declaration names it.
 */
export class CounterTotal extends Domain.View("CounterTotal", {
  from: [Counter],
  key: Counter,
  state: Schema.Struct({ total: Schema.Int }),
  initial: { total: 0 },
  evolve: {
    Incremented: (view, event) => ({ total: view.total + event.by }),
  },
}) {}

class CardChanged extends Domain.Event("CardChanged", { by: Schema.Int }) {}

/**
 * Stream of card-change entries appended by the CounterCards projection.
 *
 * @public -- domain-placement/entry.ts declares CardApi over it, whose emitted declaration names it.
 */
export class CounterCard extends Domain.Stream("CounterCard", {
  key: Counter,
  entries: [CardChanged],
}) {}

class CounterCards extends Domain.Projection("CounterCards", {
  from: [Counter],
  key: Counter,
  on: [Incremented],
  writes: [CounterCard],
}) {}

const CounterCardsLive = CounterCards.toLayer(
  Effect.gen(function* () {
    const cards = yield* CounterCard;

    return Effect.fn(function* (batch) {
      for (const input of batch) {
        yield* cards.append(input, CardChanged.make({ by: input.event.by }));
      }
    });
  }),
);

class MirrorFirst extends Domain.Saga("MirrorFirst", {
  key: CounterId,
  input: { by: Schema.Int },
}) {}

const MirrorFirstLive = MirrorFirst.toLayer(
  Effect.gen(function* () {
    const echoes = yield* Echo;

    return Effect.fn(function* (input) {
      yield* Activity.make({
        name: "mirror",
        execute: echoes.send(Mirror.make({ counterId: input.key, by: input.by })).pipe(Effect.orDie),
      });
    });
  }),
);

class StartMirror extends Domain.Policy("StartMirror", {
  from: Counter,
  on: [Incremented],
}) {}

const StartMirrorLive = StartMirror.toLayer(
  Effect.gen(function* () {
    const mirrors = yield* MirrorFirst;

    return Effect.fn(function* (input) {
      yield* mirrors.start(input.source, { by: input.event.by });
    });
  }),
);

class ArmTimer extends Domain.Policy("ArmTimer", {
  from: Counter,
  on: [Incremented],
}) {}

const ArmTimerLive = ArmTimer.toLayer(
  Effect.gen(function* () {
    const timers = yield* Timer;

    return Effect.fn(function* (input) {
      yield* timers.schedule(Ring.make({ counterId: input.source.id }), {
        at: DateTime.add(input.envelope.at, { seconds: 1 }),
        commandId: `ring:${input.envelope.seq}`,
      });
    }, Effect.orDie);
  }),
);

/** Domain model combining aggregates, view, policies, projection, stream, and saga for jurisdiction tests. */
export class Counters extends Domain.Model("Counters", {
  aggregates: [Counter, Echo, Timer],
  views: [CounterTotal],
  policies: [StartMirror, ArmTimer],
  projections: [CounterCards],
  streams: [CounterCard],
  sagas: [MirrorFirst],
}) {}

/** Public Domain API exposing Counter increments and CounterTotal view reads. */
export class CountersApi extends Domain.Api("CountersApi", {
  model: Counters,
  commands: ["Increment"],
  views: ["CounterTotal"],
  streams: [],
}) {}

/** Layer hosting the Counters model with its policies, projection, and saga implementations. */
export const CountersLive = Counters.layer(
  Layer.mergeAll(StartMirrorLive, ArmTimerLive, CounterCardsLive, MirrorFirstLive),
);

/**
 * Hosted route names of the Counters model inside its multiplexed Durable Object class.
 *
 * The host names each route of the model's one class, `Counters.Domain`, after its model (`className` in
 * `@alchemy.run/domain` `src/DurableObjects.ts`).
 */
export const hostedClasses = [
  "Counters.CounterAggregate",
  "Counters.EchoAggregate",
  "Counters.TimerAggregate",
  "Counters.CounterTotalView",
  "Counters.CounterCardsProjection",
  "Counters.CounterCardStream",
  "Counters.StartMirrorPolicy",
  "Counters.ArmTimerPolicy",
  "Counters.MirrorFirstWorkflow",
];

/**
 * All declared route names for the Counters model, including backfill run routes and the directory.
 *
 * Beside the hosted ones, the host declares a run route per backfilled consumer and the model's directory
 * (`object("DomainDirectory", …)` and `runClass` in `@alchemy.run/domain` `src/DurableObjects.ts`).
 */
export const declaredClasses = [
  ...hostedClasses,
  "Counters.CounterTotalViewRun",
  "Counters.CounterCardsProjectionRun",
  "Counters.DomainDirectory",
];

/** Builds the HTTP fetch handler for a local Counters jurisdiction fixture Worker. */
export const serve = Effect.fnUntraced(function* (calls: () => ReadonlyArray<NamespaceCall>) {
  const api = yield* CountersApi;
  const echoes = yield* Echo;
  const timers = yield* Timer;
  const totals = yield* CounterTotal;
  const cards = yield* CounterCard;

  return {
    fetch: Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;

      const [, action, id] = String.split(new URL(request.url, "http://localhost").pathname, "/");
      const counter = CounterId.make(id ?? "c-1");

      return yield* Match.value(action).pipe(
        Match.when("api", () => api.fetch),
        Match.when("calls", () => HttpServerResponse.json(calls())),
        Match.when("total", () =>
          totals.get(Counter.ref(counter)).pipe(
            Effect.orDie,
            Effect.flatMap((maybeTotal) => HttpServerResponse.json(Option.getOrElse(maybeTotal, () => ({ total: 0 })))),
          ),
        ),
        Match.when("card", () =>
          cards
            .list(Counter.ref(counter))
            .pipe(
              Effect.flatMap((page) => HttpServerResponse.json(Array.map(page.entries, (entry) => entry.event.by))),
            ),
        ),
        Match.when("echo", () => echoes.get(counter).pipe(Effect.flatMap(HttpServerResponse.json))),
        Match.when("timer", () => timers.get(counter).pipe(Effect.flatMap(HttpServerResponse.json))),
        Match.orElse(() => Effect.succeed(HttpServerResponse.empty({ status: 404 }))),
      );
    }),
  };
});
