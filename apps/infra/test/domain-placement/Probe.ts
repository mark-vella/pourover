import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as Domain from "@alchemy.run/domain";
import * as NodeWS from "@effect/platform-node/NodeWS";

import { CounterId, CountersApi } from "../local/domain-jurisdiction/model.ts";
import * as Entry from "./entry.ts";
import { NativeObservation } from "./NativeObservation.ts";

/** Error raised when a placement probe control or read endpoint fails or returns an invalid payload. */
export class ControlFailed extends Schema.TaggedError<ControlFailed, { readonly brand: unique symbol }>()(
  "ControlFailed",
  {
    route: Schema.String,
    status: Schema.Int.pipe(Schema.NullOr),
  },
) {}

const untilServed = { while: Predicate.isTagged("RpcClientError"), schedule: Schedule.spaced("1 second"), times: 30 };

/** Requests a JSON endpoint on a placement Worker, retrying until it responds 200 and decodes with `schema`. */
export const getJson = <S extends Schema.Top>(
  url: string,
  route: string,
  schema: S,
  capability?: Redacted.Redacted,
  attempts = 40,
) => {
  const requested = HttpClient.execute(
    capability === undefined
      ? HttpClientRequest.get(`${url}${route}`)
      : HttpClientRequest.get(`${url}${route}`).pipe(
          HttpClientRequest.setHeader(Entry.CAPABILITY_HEADER, Redacted.value(capability)),
        ),
  );

  const protectedResponse =
    capability === undefined
      ? requested
      : requested.pipe(Effect.provideService(HttpClient.TracerDisabledWhen, () => true));

  return protectedResponse.pipe(
    Effect.mapError(() => ControlFailed.make({ route, status: null })),
    Effect.filterOrElse(
      (response) => response.status === 200,
      (response) => ControlFailed.make({ route, status: response.status }),
    ),
    Effect.flatMap((response) => Effect.mapError(response.json, () => ControlFailed.make({ route, status: 200 }))),
    Effect.flatMap((body) =>
      Function.pipe(
        body,
        Schema.decodeEffect(schema),
        Effect.mapError(() => ControlFailed.make({ route, status: 200 })),
      ),
    ),
    Effect.retry({ schedule: Schedule.spaced("500 millis"), times: attempts }),
  );
};

/** Polls `/control/phase` until the Worker stably reports `phase` across five consecutive checks. */
export const servingPhase = (url: string, capability: Redacted.Redacted, phase: string) =>
  getJson(url, "/control/phase", Schema.Struct({ phase: Schema.String }), capability).pipe(
    Effect.repeat({ schedule: Schedule.spaced("1 second"), until: (served) => served.phase === phase }),
    Effect.andThen(
      getJson(url, "/control/phase", Schema.Struct({ phase: Schema.String }), capability).pipe(
        Effect.repeat({ schedule: Schedule.spaced("500 millis"), times: 5, until: (served) => served.phase !== phase }),
        Effect.filterOrFail(
          (served) => served.phase === phase,
          () => ControlFailed.make({ route: "/control/phase", status: 200 }),
        ),
      ),
    ),
    Effect.timeout("3 minutes"),
  );

const Total = Schema.Struct({ total: Schema.Int });

const Rings = Schema.Struct({ rings: Schema.Int });

/** Reads all recorded native placement observations from `/control/observations`. */
export const observationsAt = (url: string, capability: Redacted.Redacted) =>
  getJson(url, "/control/observations", Schema.Array(NativeObservation), capability);

/** Polls `/control/observations` until `done` returns true or 60 seconds elapse. */
export const observedUntil = (
  url: string,
  capability: Redacted.Redacted,
  done: (observations: ReadonlyArray<NativeObservation>) => boolean,
) =>
  observationsAt(url, capability).pipe(
    Effect.repeat({ schedule: Schedule.spaced("500 millis"), until: done }),
    Effect.timeoutOrElse({ duration: "60 seconds", orElse: () => observationsAt(url, capability) }),
  );

/** Snapshot of counter state across the view, projection card, echo aggregate, and workflow timer. */
export interface Snapshot {
  readonly total: number;
  readonly view: number;
  readonly card: ReadonlyArray<number>;
  readonly echo: number;
  readonly rings: number;
}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

/** Reads the current view total, card projection, echo total, and timer rings for counter `id`. */
export const snapshotAt = Effect.fnUntraced(function* (url: string, id: string) {
  const view = yield* getJson(url, `/total/${id}`, Total);
  const card = yield* getJson(url, `/card/${id}`, Schema.Array(Schema.Int));
  const echo = yield* getJson(url, `/echo/${id}`, Total);
  const timer = yield* getJson(url, `/timer/${id}`, Rings);

  return { view: view.total, card, echo: echo.total, rings: timer.rings };
});

/** Polls `snapshotAt` until the observed counter snapshot matches `expected` or 60 seconds elapse. */
export const settledSnapshot = (url: string, id: string, expected: Omit<Snapshot, "total">) =>
  snapshotAt(url, id).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("500 millis"),
      until: (seen) =>
        Effect.all([encodeJson(seen), encodeJson(expected)], { concurrency: 1 }).pipe(
          Effect.map(([seenText, expectedText]) => seenText === expectedText),
          Effect.orDie,
        ),
    }),
    Effect.timeoutOrElse({ duration: "60 seconds", orElse: () => snapshotAt(url, id) }),
  );

const clients = Effect.fnUntraced(function* (url: string) {
  const http = yield* Domain.protocolHttp(`${url}/api`).pipe(Layer.build);

  const socket = yield* Domain.protocolWebSocket(`${url}/api`).pipe(
    Layer.provide(NodeWS.layerWebSocketConstructor),
    Layer.build,
  );

  const cardSocket = yield* Domain.protocolWebSocket(`${url}/cards`).pipe(
    Layer.provide(NodeWS.layerWebSocketConstructor),
    Layer.build,
  );

  const commands = yield* Effect.provideContext(CountersApi.client, http);
  const reads = yield* Effect.provideContext(CountersApi.client, socket);
  const cards = yield* Effect.provideContext(Entry.CardApi.client, cardSocket);

  return { commands, reads, cards };
});

/** Starts scoped WebSocket watches on the counter view and card stream for `id`. */
export const watching = Effect.fnUntraced(function* (url: string, id: string) {
  const { reads, cards } = yield* clients(url);
  const counter = CounterId.make(id);
  const seen = yield* Ref.make<ReadonlyArray<number | null>>([]);
  const cardFrames = yield* Ref.make(0);

  yield* reads.CounterTotal.watch(counter).pipe(
    Stream.runForEach((frame) => Ref.update(seen, Array.append(frame.state === null ? null : frame.state.total))),
    Effect.retry(untilServed),
    Effect.forkScoped,
  );
  yield* cards.CounterCard.watch(counter).pipe(
    Stream.runForEach(() => Ref.update(cardFrames, (n) => n + 1)),
    Effect.retry(untilServed),
    Effect.forkScoped,
  );

  const until = (count: number) =>
    Ref.get(seen).pipe(
      Effect.repeat({ schedule: Schedule.spaced("50 millis"), until: (frames) => frames.length >= count }),
      Effect.timeout("45 seconds"),
    );

  return { seen, cardFrames, until };
});

/** Sends an `Increment` command for counter `id` under `commandId` and returns its reply and commit summary. */
export const increment = Effect.fnUntraced(function* (url: string, id: string, by: number, commandId: string) {
  const { commands } = yield* clients(url);

  return yield* commands.Increment({ counterId: CounterId.make(id), by }, { commandId }).pipe(
    Effect.retry(untilServed),
    Effect.map((result) => ({
      reply: result.reply,
      stream: result.stream,
      version: result.version,
      commits: Array.map(result.commits, (commit) => ({ stream: commit.stream, version: commit.version })),
    })),
  );
});

/** Returns sorted distinct class names observed inside a Durable Object during `phase`. */
export const classesOf = (observations: ReadonlyArray<NativeObservation>, phase: string) =>
  Function.pipe(
    observations,
    Array.flatMap((o) => (o.phase === phase && o.inObject && o.id !== null ? [o.className] : [])),
    Array.dedupe,
    Array.sort(Order.String),
  );

/**
 * Touches an Echo instance via `EchoApi.Touch` to observe placement inside its object without mutating state.
 */
export const touchingEcho = Effect.fnUntraced(function* (url: string, id: string) {
  const http = yield* Domain.protocolHttp(`${url}/echoes`).pipe(Layer.build);
  const echoes = yield* Effect.provideContext(Entry.EchoApi.client, http);

  return yield* echoes.Touch({ counterId: CounterId.make(id) }).pipe(
    Effect.retry(untilServed),
    Effect.map((touched) => touched.reply.total),
  );
});
