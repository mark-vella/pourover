import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Domain from "@alchemy.run/domain";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";

/** Branded identifier for a Ticker aggregate instance in the view-outbox redelivery fixture. */
export const TickerId = Schema.NonEmptyString.pipe(Schema.brand("TickerId"));

class Bumped extends Domain.Event("Bumped", {}) {}

class Bump extends Domain.Command("Bump", { input: { tickerId: TickerId }, events: [Bumped] }) {}

class Ticker extends Domain.Aggregate("Ticker", {
  id: TickerId,
  state: Schema.Struct({ bumps: Schema.Finite }),
  initial: { bumps: 0 },
  commands: [Bump],
  keyOf: (command) => command.tickerId,
  decide: { Bump: () => [Bumped.make({})] },
  evolve: { Bumped: (state) => ({ bumps: state.bumps + 1 }) },
}) {}

class FeedEmitted extends Domain.Event("FeedEmitted", { count: Schema.Finite }) {}

class TickerFeed extends Domain.View("TickerFeed", {
  from: [Ticker],
  key: Ticker,
  state: Schema.Struct({ count: Schema.Finite }),
  initial: { count: 0 },
  evolve: { Bumped: (state) => ({ count: state.count + 1 }) },
  events: [FeedEmitted],
  emit: {
    Bumped: (_event, change) => (change.after === null ? undefined : FeedEmitted.make({ count: change.after.count })),
  },
}) {}

class FeedSink extends Domain.ExternalSystem("FeedSink", {
  take: { args: { key: TickerId, count: Schema.Finite } },
}) {}

class FeedConsumer extends Domain.Policy("FeedConsumer", { from: TickerFeed, on: [FeedEmitted] }) {}

const FeedConsumerLive = FeedConsumer.toLayer(
  Effect.gen(function* () {
    const sink = yield* FeedSink;

    return Effect.fn(function* (input) {
      yield* sink.take({ key: input.source.id, count: input.event.count });
    }, Effect.orDie);
  }),
);

class Feeds extends Domain.Model("Feeds", { aggregates: [Ticker], views: [TickerFeed], policies: [FeedConsumer] }) {}

/** Public Domain API exposing Ticker bumps for the local view-outbox redelivery test. */
export class FeedsApi extends Domain.Api("FeedsApi", {
  model: Feeds,
  commands: ["Bump"],
  views: [],
  streams: [],
}) {}

type Take = { readonly startedAt: number; readonly count: number };

type Hang = { readonly installedAt: number; firedAt: number | null };

const takes: Record<string, Array<Take>> = {};

const hangs: Record<string, Hang> = {};

// A hung receive holds its object's blockConcurrencyWhile gate until workerd resets the instance.
const hangNextReceive = Effect.fnUntraced(function* (key: string) {
  const maybeState = yield* Effect.serviceOption(Cloudflare.DurableObjectState);

  if (Option.isNone(maybeState)) {
    return yield* Effect.die(new Error("The feed sink ran without its Durable Object state"));
  }

  const native = maybeState.value.raw.storage;
  const installedAt = yield* Clock.currentTimeMillis;
  const hang: Hang = { installedAt, firedAt: null };
  hangs[key] = hang;

  const hanging = () => {
    Reflect.deleteProperty(native, "transaction");
    // oxlint-disable-next-line effecttsgo/global-date -- this shim replaces the native storage transaction, which workerd calls outside any Effect fiber
    hang.firedAt = Date.now();

    // oxlint-disable-next-line effecttsgo/new-promise -- the shimmed native storage transaction must return a Promise, and this one never settles so the receive hangs
    return new Promise<never>(() => {});
  };

  return yield* Effect.sync(() => {
    Object.defineProperty(native, "transaction", { configurable: true, value: hanging });
  });
});

const ScriptedFeedSink = FeedSink.toLayer(
  Effect.succeed({
    take: Effect.fnUntraced(function* (input) {
      const startedAt = yield* Clock.currentTimeMillis;

      if (input.count === 1 && hangs[input.key] === undefined) {
        yield* hangNextReceive(input.key);

        // Since beta.88 a policy drains from its alarm. A take that returned here would hand the planted transaction to
        // the alarm's own bookkeeping (alchemy src/Workers/Workerd/AlarmCallback.ts:599), outside blockConcurrencyWhile,
        // so workerd would never reset the object and the View's delivery would never meet the fault (measured: the
        // hang fired 3 ms after it was planted, and the policy's next drain had not run 157 s later). Held, the View's
        // delivery of the next event takes the planted transaction first. Workerd's reset of the object ends this take,
        // and its row is taken again after the reset.
        return yield* Effect.never;
      }

      return yield* Effect.sync(() => {
        (takes[input.key] ??= []).push({ startedAt, count: input.count });
      });
    }),
  }),
);

const FeedsLive = Feeds.layer(FeedConsumerLive.pipe(Layer.provide(ScriptedFeedSink))).pipe(
  Layer.provide(DomainCloudflare.layerDurableObjects()),
);

/** Local fixture Worker exercising view-to-policy outbox redelivery across a hung policy receive. */
export default class ViewOutboxWorker extends Cloudflare.Worker<ViewOutboxWorker>()(
  "OnboardingRedeliveryViews",
  { main: import.meta.url },
  Effect.gen(function* () {
    const api = yield* FeedsApi;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const { pathname } = new URL(request.url, "http://localhost");

        if (pathname === "/takes") {
          return yield* HttpServerResponse.json(takes);
        }

        if (pathname === "/hangs") {
          return yield* HttpServerResponse.json(hangs);
        }

        return yield* api.fetch;
      }),
    };
  }).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture Worker is its own runtime entry point.
    Effect.provide(FeedsLive),
  ),
) {}
