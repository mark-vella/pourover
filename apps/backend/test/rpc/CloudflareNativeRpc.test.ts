import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcMessage from "effect/rpc/RpcMessage";
import * as Schema from "effect/Schema";

import { assert, expect, it } from "@effect/vitest";

import {
  type CloudflareNativeRpcStubCall,
  makeCloudflareNativeRpcClient,
} from "../../src/rpc/CloudflareNativeRpcClient.ts";
import {
  type CloudflareNativeRpcHandler,
  makeCloudflareNativeRpcHandler,
} from "../../src/rpc/CloudflareNativeRpcHandler.ts";

class NameRejected extends Schema.TaggedError<NameRejected, { readonly brand: unique symbol }>()("NameRejected", {
  reason: Schema.String,
}) {}

const GreetPayload = { name: Schema.String, at: Schema.Date };

const Greeting = Schema.Struct({ message: Schema.String, at: Schema.Date });

const Greet = Rpc.make("Greet", { payload: GreetPayload, success: Greeting, error: NameRejected });

const GreetWhenOpened = Rpc.make("GreetWhenOpened", { payload: GreetPayload, success: Greeting });

const ServerSpan = Rpc.make("ServerSpan", {
  success: Schema.Struct({
    traceId: Schema.String,
    parentSpanId: Schema.String.pipe(Schema.NullOr),
    callerMarker: Schema.String,
  }),
});

const TestRpcs = RpcGroup.make(Greet, GreetWhenOpened, ServerSpan);

const sentAt = DateTime.makeUnsafe("2026-10-23T00:00:00.000Z").pipe(DateTime.toDate);

const greet = (name: string, at: Date) => Effect.succeed({ message: `Hello, ${name}`, at });

const CallerMarker = Context.Reference("CallerMarker", { defaultValue: () => "absent" });

const addressedTo =
  (requestId: string | number) =>
  (batch: ReadonlyArray<RpcMessage.FromServerEncoded>): ReadonlyArray<RpcMessage.FromServerEncoded> =>
    Array.map(batch, (response) => (Predicate.isTagged(response, "Exit") ? { ...response, requestId } : response));

const stubUnavailable: CloudflareNativeRpcStubCall = () =>
  RpcClientError.RpcClientError.make({
    reason: RpcClientError.RpcClientDefect.make({ message: "stub unavailable", cause: null }),
  });

const cloudflareRpcStub =
  (serverCall: CloudflareNativeRpcHandler, calleeContext: Context.Context<never>): CloudflareNativeRpcStubCall =>
  (request) =>
    serverCall(structuredClone(request)).pipe(
      Effect.updateContext((_callerContext: Context.Context<never>) => calleeContext),
      Effect.map((batch) => structuredClone(batch)),
    );

const harness = Effect.gen(function* () {
  const arrived = yield* Deferred.make<void>();
  const opened = yield* Deferred.make<void>();
  const interrupted = yield* Deferred.make<void>();

  const handlers = yield* TestRpcs.toHandlers({
    Greet: (payload) => {
      if (payload.name === "") {
        return NameRejected.make({ reason: "empty name" });
      }

      if (payload.name === "boom") {
        return Effect.die(new Error("boom"));
      }

      return greet(payload.name, payload.at);
    },
    GreetWhenOpened: (payload) =>
      Deferred.succeed(arrived, undefined).pipe(
        Effect.andThen(Deferred.await(opened)),
        Effect.andThen(greet(payload.name, payload.at)),
        Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
      ),
    ServerSpan: () =>
      Effect.zipWith(Effect.orDie(Effect.currentSpan), CallerMarker, (span, callerMarker) => ({
        traceId: span.traceId,
        parentSpanId: Option.getOrNull(Option.map(span.parent, (parent) => parent.spanId)),
        callerMarker,
      })),
  });

  const serverCall = yield* makeCloudflareNativeRpcHandler(TestRpcs).pipe(Effect.provideContext(handlers));
  const calleeContext = yield* Effect.context();

  const requests: globalThis.Array<RpcMessage.RequestEncoded> = [];
  const responses: globalThis.Array<ReadonlyArray<RpcMessage.FromServerEncoded>> = [];

  const stub = cloudflareRpcStub(serverCall, calleeContext);

  const client = yield* makeCloudflareNativeRpcClient(TestRpcs, (request) => {
    requests.push(request);

    return stub(request).pipe(
      Effect.map((batch) => {
        responses.push(batch);

        return batch;
      }),
    );
  });

  return { client, stub, requests, responses, arrived, opened, interrupted };
});

it.effect("returns a decoded success", () =>
  Effect.gen(function* () {
    const { client } = yield* harness;

    const greeting = yield* client.Greet({ name: "Ada", at: sentAt });

    expect(greeting).toStrictEqual({
      message: "Hello, Ada",
      at: DateTime.makeUnsafe("2026-10-23T00:00:00.000Z").pipe(DateTime.toDate),
    });
  }),
);

it.effect("returns a declared failure as an instance of its class", () =>
  Effect.gen(function* () {
    const { client } = yield* harness;

    const error = yield* Effect.flip(client.Greet({ name: "", at: sentAt }));

    expect(error).toBeInstanceOf(NameRejected);
    expect(error).toMatchObject({ reason: "empty name" });
  }),
);

it.effect("returns a handler defect as encoded responses rather than failing the call", () =>
  Effect.gen(function* () {
    const { client, responses } = yield* harness;

    const exit = yield* Effect.exit(client.Greet({ name: "boom", at: sentAt }));

    expect(responses).toStrictEqual([[RpcMessage.ResponseDefectEncoded({ name: "Error", message: "boom" })]]);
    expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({ message: "boom" });
  }),
);

it.effect("sends the stub a plain, cloneable request with encoded payload and span ids", () =>
  Effect.gen(function* () {
    const { client, requests } = yield* harness;

    const span = yield* Effect.withSpan(
      Effect.gen(function* () {
        yield* Effect.exit(client.Greet({ name: "Ada", at: sentAt }));

        return yield* Effect.orDie(Effect.currentSpan);
      }),
      "caller",
    );

    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(Object.getPrototypeOf(request)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(request?.payload)).toBe(Object.prototype);
    expect(request).toMatchObject({
      tag: "Greet",
      payload: { name: "Ada", at: "2026-10-23T00:00:00.000Z" },
      headers: [],
      traceId: span.traceId,
      spanId: expect.any(String),
      sampled: true,
    });
    expect(structuredClone(request)).toStrictEqual(request);
  }),
);

it.effect("parents the server handler span on the caller's span without sharing the caller's context", () =>
  Effect.gen(function* () {
    const { client, requests } = yield* harness;

    const [callerSpan, serverSpan] = yield* Effect.withSpan(
      Effect.all([Effect.orDie(Effect.currentSpan), client.ServerSpan()], { concurrency: 1 }),
      "caller",
    ).pipe(Effect.provideService(CallerMarker, "caller-only"));

    const [request] = requests;
    expect(serverSpan.callerMarker).toBe("absent");
    expect(serverSpan.traceId).toBe(callerSpan.traceId);
    expect(serverSpan.parentSpanId).toBe(request?.spanId);
    expect(serverSpan.parentSpanId).not.toBe(callerSpan.spanId);
  }),
);

it.effect("keeps concurrent calls apart", () =>
  Effect.gen(function* () {
    const { client, arrived, opened } = yield* harness;

    const first = yield* Effect.forkChild(client.GreetWhenOpened({ name: "Ada", at: sentAt }));
    yield* Deferred.await(arrived);
    const second = yield* client.Greet({ name: "Grace", at: sentAt });
    yield* Deferred.succeed(opened, undefined);

    const firstGreeting = yield* Fiber.join(first);

    expect(second).toStrictEqual({ message: "Hello, Grace", at: sentAt });
    expect(firstGreeting).toStrictEqual({ message: "Hello, Ada", at: sentAt });
  }),
);

it.effect("does not fail a concurrent call when another call defects", () =>
  Effect.gen(function* () {
    const { client, arrived, opened } = yield* harness;

    const pending = yield* Effect.forkChild(client.GreetWhenOpened({ name: "Ada", at: sentAt }));
    yield* Deferred.await(arrived);
    const defected = yield* Effect.exit(client.Greet({ name: "boom", at: sentAt }));
    yield* Deferred.succeed(opened, undefined);

    const pendingGreeting = yield* Fiber.join(pending);

    expect(Exit.isFailure(defected)).toBe(true);
    expect(pendingGreeting).toStrictEqual({ message: "Hello, Ada", at: sentAt });
  }),
);

it.effect("interrupts the server handler when the caller is interrupted", () =>
  Effect.gen(function* () {
    const { client, arrived, interrupted } = yield* harness;

    const held = yield* Effect.forkChild(client.GreetWhenOpened({ name: "Ada", at: sentAt }));
    yield* Deferred.await(arrived);
    yield* Fiber.interrupt(held);
    yield* Deferred.await(interrupted);

    const greeting = yield* client.Greet({ name: "Grace", at: sentAt });

    expect(greeting).toStrictEqual({ message: "Hello, Grace", at: sentAt });
  }),
);

const failedProtocolDefect = Effect.fnUntraced(function* (call: CloudflareNativeRpcStubCall) {
  const client = yield* makeCloudflareNativeRpcClient(TestRpcs, call);

  const error = yield* Effect.flip(client.Greet({ name: "Ada", at: sentAt }));

  assert.instanceOf(error, RpcClientError.RpcClientError);
  assert.instanceOf(error.reason, RpcClientError.RpcClientDefect);

  return error.reason;
});

const failedProtocolMessage = (call: CloudflareNativeRpcStubCall) =>
  Effect.map(failedProtocolDefect(call), (defect) => defect.message);

it.effect("fails with RpcClientError when the stub returns no responses, naming the request without its payload", () =>
  Effect.gen(function* () {
    const requests: globalThis.Array<RpcMessage.RequestEncoded> = [];

    const defect = yield* failedProtocolDefect((request) => {
      requests.push(request);

      return Effect.succeed([]);
    });

    const [request] = requests;

    expect({ message: defect.message, cause: defect.cause }).toStrictEqual({
      message: "Received no native RPC response",
      cause: { id: request?.id, tag: "Greet" },
    });
  }),
);

it.effect("fails with RpcClientError when the responses never complete the request", () =>
  Effect.gen(function* () {
    const message = yield* failedProtocolMessage(() => Effect.succeed([RpcMessage.constPong]));

    expect(message).toBe("Native RPC response ended before the request completed");
  }),
);

it.effect("fails with RpcClientError when the response answers an unknown request", () =>
  Effect.gen(function* () {
    const { stub } = yield* harness;

    const message = yield* failedProtocolMessage((request) => Effect.map(stub(request), addressedTo("unknown")));

    expect(message).toBe("Native RPC response reached other requests");
  }),
);

it.effect("fails only the misdirected call when a response answers a pending sibling", () =>
  Effect.gen(function* () {
    const { stub, arrived, opened } = yield* harness;
    const requests: globalThis.Array<RpcMessage.RequestEncoded> = [];
    const forged: globalThis.Array<CloudflareNativeRpcStubCall> = [];

    const client = yield* makeCloudflareNativeRpcClient(TestRpcs, (request) => {
      requests.push(request);
      const next = forged.shift() ?? stub;

      return next(request);
    });

    const pending = yield* Effect.forkChild(client.GreetWhenOpened({ name: "Ada", at: sentAt }));
    yield* Deferred.await(arrived);

    const [pendingRequest] = requests;
    assert.isDefined(pendingRequest);
    forged.push((request) => Effect.map(stub(request), addressedTo(pendingRequest.id)));

    const misdirected = yield* Effect.flip(client.Greet({ name: "Grace", at: sentAt }));

    assert.instanceOf(misdirected, RpcClientError.RpcClientError);
    expect(misdirected.reason.message).toBe("Native RPC response reached other requests");
    expect(pending.pollUnsafe()).toBeUndefined();

    yield* Deferred.succeed(opened, undefined);
    const pendingGreeting = yield* Fiber.join(pending);
    expect(pendingGreeting).toStrictEqual({ message: "Hello, Ada", at: sentAt });
  }),
);

it.effect("fails only the call whose stub returns a ClientProtocolError", () =>
  Effect.gen(function* () {
    const { stub, arrived, opened } = yield* harness;
    const forged: globalThis.Array<CloudflareNativeRpcStubCall> = [];

    const client = yield* makeCloudflareNativeRpcClient(TestRpcs, (request) => {
      const next = forged.shift() ?? stub;

      return next(request);
    });

    const pending = yield* Effect.forkChild(client.GreetWhenOpened({ name: "Ada", at: sentAt }));
    yield* Deferred.await(arrived);

    forged.push(() =>
      Effect.succeed([
        {
          // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- effect 4.2.1 RpcMessage exports no ClientProtocolError constructor.
          _tag: "ClientProtocolError",
          error: RpcClientError.RpcClientError.make({
            reason: RpcClientError.RpcClientDefect.make({ message: "forged protocol error", cause: null }),
          }),
        },
      ]),
    );
    const failed = yield* Effect.flip(client.Greet({ name: "Grace", at: sentAt }));

    yield* Deferred.succeed(opened, undefined);
    const pendingGreeting = yield* Fiber.join(pending);
    expect(pendingGreeting).toStrictEqual({ message: "Hello, Ada", at: sentAt });
    assert.instanceOf(failed, RpcClientError.RpcClientError);
    expect(failed.reason.message).toBe("Native RPC response reached other requests");
  }),
);

const observingRequestEntries = <A, E, R>(make: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const NativeMap = globalThis.Map;
      const entryMaps = new Set<Map<unknown, unknown>>();

      class EntryMap<K, V> extends NativeMap<K, V> {
        override set(key: K, value: V) {
          if (Predicate.hasProperty(value, "rpc") && value.rpc === Greet) {
            entryMaps.add(this);
          }

          return super.set(key, value);
        }
      }

      globalThis.Map = EntryMap;

      return { NativeMap, entryMaps };
    }),
    (state) => Effect.map(make, (made) => [made, state.entryMaps] as const),
    (state) =>
      Effect.sync(() => {
        globalThis.Map = state.NativeMap;
      }),
  );

it.effect("releases each failed request so the same client keeps serving later calls", () =>
  Effect.gen(function* () {
    const { stub } = yield* harness;

    const failing: globalThis.Array<CloudflareNativeRpcStubCall> = [
      stubUnavailable,
      stubUnavailable,
      stubUnavailable,
      () => Effect.succeed([]),
      () => Effect.succeed([RpcMessage.constPong]),
    ];

    const [client, entryMaps] = yield* observingRequestEntries(
      makeCloudflareNativeRpcClient(TestRpcs, (request) => {
        const next = failing.shift() ?? stub;

        return next(request);
      }),
    );

    for (let attempt = 0; attempt < 5; attempt++) {
      const error = yield* Effect.flip(client.Greet({ name: "Ada", at: sentAt }));
      assert.instanceOf(error, RpcClientError.RpcClientError);
    }

    const greeting = yield* client.Greet({ name: "Ada", at: sentAt });

    expect(greeting).toStrictEqual({ message: "Hello, Ada", at: sentAt });
    expect(Array.map([...entryMaps], (entries) => entries.size)).toStrictEqual([0, 0]);
  }),
);
