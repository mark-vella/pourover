import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Domain from "@alchemy.run/domain";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import * as NodeWS from "@effect/platform-node/NodeWS";
import { expect } from "@effect/vitest";

import * as Providers from "../../src/providers.ts";
import * as Scenario from "../Scenario.ts";
import * as JurisdictionDefault from "./domain-jurisdiction/default/worker.ts";
import * as JurisdictionEu from "./domain-jurisdiction/eu/worker.ts";
import * as JurisdictionFaulty from "./domain-jurisdiction/faulty/worker.ts";
import * as Model from "./domain-jurisdiction/model.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Providers.cloudflareDomainProviders,
  state: Alchemy.localState(),
  dev: true,
});

const Stack = Alchemy.Stack(
  "PouroverDomainJurisdiction",
  { providers: Providers.cloudflareDomainProviders, state: Alchemy.localState() },
  Effect.gen(function* () {
    const unrestricted = yield* JurisdictionDefault.default;
    const eu = yield* JurisdictionEu.default;
    const faulty = yield* JurisdictionFaulty.default;

    return {
      unrestricted: unrestricted.url.as<string>(),
      eu: eu.url.as<string>(),
      faulty: faulty.url.as<string>(),
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll(Scenario.destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

type RecordedCall = typeof RecordedCall.Type;

const RecordedCall = Schema.Struct({
  namespace: Schema.String,
  op: Schema.Literals(["jurisdiction", "getByName"]),
  arg: Schema.String,
});

const Calls = Schema.Array(RecordedCall);

const untilServed = { while: Predicate.isTagged("RpcClientError"), schedule: Schedule.spaced("1 second"), times: 30 };

const Total = Schema.Struct({ total: Schema.Int });

const Card = Schema.Array(Schema.Int);

const Rings = Schema.Struct({ rings: Schema.Int });

const getJson = <S extends Schema.Top>(url: string, schema: S) =>
  HttpClient.get(url).pipe(
    Effect.filterOrFail((response) => response.status === 200),
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 40 }),
  );

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const eventually = Effect.fnUntraced(function* <S extends Schema.Top>(input: {
  readonly url: string;
  readonly schema: S;
  readonly expected: S["Type"];
}) {
  const expectedText = yield* encodeJson(input.expected);

  return yield* getJson(input.url, input.schema).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("250 millis"),
      until: (body) => encodeJson(body).pipe(Effect.map((text) => text === expectedText)),
    }),
    Effect.timeout("30 seconds"),
  );
});

const callsAt = (url: string) => getJson(`${url}/calls`, Calls);

const sorted = Array.sort(Order.String);

const clients = Effect.fnUntraced(function* (url: string) {
  const http = yield* Layer.build(Domain.protocolHttp(`${url}/api`));

  const socket = yield* Layer.build(
    Domain.protocolWebSocket(`${url}/api`).pipe(Layer.provide(NodeWS.layerWebSocketConstructor)),
  );

  const commands = yield* Effect.provideContext(Model.CountersApi.client, http);
  const reads = yield* Effect.provideContext(Model.CountersApi.client, socket);

  return { commands, reads };
});

const roundTrip = Effect.fnUntraced(function* (url: string) {
  const counter = Model.CounterId.make("c-1");
  const { commands, reads } = yield* clients(url);
  const watched = yield* Ref.make<ReadonlyArray<number | null>>([]);

  yield* reads.CounterTotal.watch(counter).pipe(
    Stream.runForEach((snapshot) =>
      Ref.update(watched, Array.append(snapshot.state === null ? null : snapshot.state.total)),
    ),
    Effect.retry(untilServed),
    Effect.forkScoped,
  );

  const watchedUntil = (count: number) =>
    Ref.get(watched).pipe(
      Effect.repeat({ schedule: Schedule.spaced("20 millis"), until: (seen) => seen.length >= count }),
      Effect.timeout("30 seconds"),
    );

  yield* watchedUntil(1);

  const first = yield* commands
    .Increment({ counterId: counter, by: 2 }, { commandId: "increment-1" })
    .pipe(Effect.retry(untilServed));

  // A view applies the deliveries it has in one step and pushes once, so wait for each change.
  yield* watchedUntil(2);
  const resent = yield* commands.Increment({ counterId: counter, by: 2 }, { commandId: "increment-1" });
  const second = yield* commands.Increment({ counterId: counter, by: 3 }, { commandId: "increment-2" });
  const seen = yield* watchedUntil(3);

  const total = yield* eventually({ url: `${url}/total/c-1`, schema: Total, expected: { total: 5 } });
  const card = yield* eventually({ url: `${url}/card/c-1`, schema: Card, expected: [2, 3] });
  const echo = yield* eventually({ url: `${url}/echo/c-1`, schema: Total, expected: { total: 2 } });
  const timer = yield* eventually({ url: `${url}/timer/c-1`, schema: Rings, expected: { rings: 2 } });
  const untouched = yield* commands.CounterTotal.get(Model.CounterId.make("c-2"));

  return {
    replies: [first.reply, resent.reply, second.reply],
    resentVersion: resent.version === first.version,
    seen,
    total,
    card,
    echo,
    timer,
    untouched,
  };
});

const expectedRoundTrip = {
  replies: [{ total: 2 }, { total: 2 }, { total: 5 }],
  resentVersion: true,
  seen: [null, 2, 5],
  total: { total: 5 },
  card: [2, 3],
  echo: { total: 2 },
  timer: { rings: 2 },
  untouched: null,
};

const restrictions = (calls: ReadonlyArray<RecordedCall>) =>
  Function.pipe(
    calls,
    Array.filter((call) => call.op === "jurisdiction"),
    Array.map((call) => `${call.namespace}:${call.arg}`),
  );

const addressedNamespaces = (calls: ReadonlyArray<RecordedCall>) =>
  Function.pipe(
    calls,
    Array.filter((call) => call.op === "getByName"),
    Array.map((call) => call.namespace),
    Array.dedupe,
    sorted,
  );

test(
  "the published default entry exposes the factories, and the same options return the same Layer",
  Effect.sync(() => {
    const eu = DomainCloudflare.layerDurableObjects({ jurisdiction: "eu" });
    const euAgain = DomainCloudflare.layerDurableObjects({ jurisdiction: "eu" });
    const engine = Cloudflare.Workflows.layerDurableObjectEngine({ jurisdiction: "eu" });
    const engineAgain = Cloudflare.Workflows.layerDurableObjectEngine({ jurisdiction: "eu" });

    expect({
      sameDefault: DomainCloudflare.layerDurableObjects() === DomainCloudflare.layerDurableObjects({}),
      sameEu: eu === euAgain,
      euIsAnotherLayer: eu !== DomainCloudflare.layerDurableObjects(),
      sameEngine: engine === engineAgain,
      engineConstantRetired: "DurableObjectEngine" in Cloudflare.Workflows,
    }).toStrictEqual({
      sameDefault: true,
      sameEu: true,
      euIsAnotherLayer: true,
      sameEngine: true,
      engineConstantRetired: false,
    });
  }),
);

test(
  "without an option, every path works on the unrestricted namespaces and nothing asks for a jurisdiction",
  Effect.gen(function* () {
    const { unrestricted } = yield* stack;
    const result = yield* roundTrip(unrestricted);
    const calls = yield* callsAt(unrestricted);

    expect({ ...result, restrictions: restrictions(calls), addressed: addressedNamespaces(calls) }).toStrictEqual({
      ...expectedRoundTrip,
      restrictions: [],
      addressed: expect.arrayContaining([
        "Counters.CounterAggregate",
        "Counters.CounterTotalView",
        "Counters.CounterCardStream",
      ]),
    });
  }),
  { timeout: 120_000 },
);

test(
  "with the EU option on local workerd, every declared route asks for eu once, falls back, and every path still works",
  Effect.gen(function* () {
    const { eu } = yield* stack;
    const result = yield* roundTrip(eu);
    const calls = yield* callsAt(eu);

    expect({
      ...result,
      restrictions: sorted(restrictions(calls)),
      addressed: Array.filter(addressedNamespaces(calls), (namespace) =>
        Function.pipe(namespace, String.includes("@")),
      ),
    }).toStrictEqual({
      ...expectedRoundTrip,
      // Each declared route of the model's one class, `Counters.Domain`, places it once, and so does the deploy's
      // migration, which reaches every object through it (`layout` in @alchemy.run/domain src/Cloudflare/index.ts).
      restrictions: Array.replicate("Counters.Domain:eu", Model.declaredClasses.length + 1),
      addressed: [],
    });
  }),
  { timeout: 120_000 },
);

test(
  "a restriction failure other than local workerd's own is not swallowed: the Worker does not start",
  Effect.gen(function* () {
    const { faulty, unrestricted } = yield* stack;
    yield* callsAt(unrestricted);

    const statuses = yield* Effect.forEach(
      Array.range(1, 3),
      () => HttpClient.get(`${faulty}/calls`).pipe(Effect.map((response) => response.status)),
      { concurrency: 1 },
    );

    expect(statuses).toStrictEqual([500, 500, 500]);
  }),
  { timeout: 60_000 },
);
