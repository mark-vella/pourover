import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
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
import { CAPABILITY_HEADER, CardApi, EchoApi } from "./entry.ts";
import { NativeObservation } from "./NativeObservation.ts";

export class ControlFailed extends Schema.TaggedError<ControlFailed, { readonly brand: unique symbol }>()(
  "ControlFailed",
  {
    route: Schema.String,
    status: Schema.NullOr(Schema.Int),
  },
) {}

const untilServed = { while: Predicate.isTagged("RpcClientError"), schedule: Schedule.spaced("1 second"), times: 30 };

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
          HttpClientRequest.setHeader(CAPABILITY_HEADER, Redacted.value(capability)),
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
      (response) => Effect.fail(ControlFailed.make({ route, status: response.status })),
    ),
    Effect.flatMap((response) => Effect.mapError(response.json, () => ControlFailed.make({ route, status: 200 }))),
    Effect.flatMap((body) =>
      Effect.mapError(Schema.decodeEffect(schema)(body), () => ControlFailed.make({ route, status: 200 })),
    ),
    Effect.retry({ schedule: Schedule.spaced("500 millis"), times: attempts }),
  );
};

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

export const observationsAt = (url: string, capability: Redacted.Redacted) =>
  getJson(url, "/control/observations", Schema.Array(NativeObservation), capability);

export const observedUntil = (
  url: string,
  capability: Redacted.Redacted,
  done: (observations: ReadonlyArray<NativeObservation>) => boolean,
) =>
  observationsAt(url, capability).pipe(
    Effect.repeat({ schedule: Schedule.spaced("500 millis"), until: done }),
    Effect.timeoutOrElse({ duration: "60 seconds", orElse: () => observationsAt(url, capability) }),
  );

export interface Snapshot {
  readonly total: number;
  readonly view: number;
  readonly card: ReadonlyArray<number>;
  readonly echo: number;
  readonly rings: number;
}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const snapshotAt = Effect.fnUntraced(function* (url: string, id: string) {
  const view = yield* getJson(url, `/total/${id}`, Total);
  const card = yield* getJson(url, `/card/${id}`, Schema.Array(Schema.Int));
  const echo = yield* getJson(url, `/echo/${id}`, Total);
  const timer = yield* getJson(url, `/timer/${id}`, Rings);

  return { view: view.total, card, echo: echo.total, rings: timer.rings };
});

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
  const http = yield* Layer.build(Domain.protocolHttp(`${url}/api`));
  const sockets = Domain.protocolWebSocket(`${url}/api`).pipe(Layer.provide(NodeWS.layerWebSocketConstructor));

  const cardSockets = Domain.protocolWebSocket(`${url}/cards`).pipe(Layer.provide(NodeWS.layerWebSocketConstructor));

  const socket = yield* Layer.build(sockets);
  const cardSocket = yield* Layer.build(cardSockets);
  const commands = yield* Effect.provideContext(CountersApi.client, http);
  const reads = yield* Effect.provideContext(CountersApi.client, socket);
  const cards = yield* Effect.provideContext(CardApi.client, cardSocket);

  return { commands, reads, cards };
});

export const watching = Effect.fnUntraced(function* (url: string, id: string) {
  const { reads, cards } = yield* clients(url);
  const counter = CounterId.make(id);
  const seen = yield* Ref.make<ReadonlyArray<number | null>>([]);
  const cardFrames = yield* Ref.make(0);

  yield* reads.CounterTotal.watch(counter).pipe(
    Stream.runForEach(({ state }) => Ref.update(seen, Array.append(state === null ? null : state.total))),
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

export const increment = Effect.fnUntraced(function* (url: string, id: string, by: number, commandId: string) {
  const { commands } = yield* clients(url);

  return yield* commands.Increment({ counterId: CounterId.make(id), by }, { commandId }).pipe(
    Effect.retry(untilServed),
    Effect.map(({ reply, stream, version, commits }) => ({
      reply,
      stream,
      version,
      commits: Array.map(commits, (commit) => ({ stream: commit.stream, version: commit.version })),
    })),
  );
});

export const classesOf = (observations: ReadonlyArray<NativeObservation>, phase: string) =>
  Array.sort(
    Array.dedupe(
      Array.flatMap(observations, (o) => (o.phase === phase && o.inObject && o.id !== null ? [o.className] : [])),
    ),
    Order.String,
  );

/**
 * Reaches an Echo instance from inside its object without changing it: since beta.86 Domain serves no aggregate read on an Api
 * (@alchemy.run/domain src/Api.ts:1258-1261), so the gate sends `Touch`, which records nothing.
 */
export const touchingEcho = Effect.fnUntraced(function* (url: string, id: string) {
  const http = yield* Layer.build(Domain.protocolHttp(`${url}/echoes`));
  const echoes = yield* Effect.provideContext(EchoApi.client, http);
  const touched = yield* echoes.Touch({ counterId: CounterId.make(id) }).pipe(Effect.retry(untilServed));

  return touched.reply.total;
});
