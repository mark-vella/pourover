import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as Tracer from "effect/Tracer";
import { AsyncLocalStorage } from "node:async_hooks";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { layer as cloudflareTracerLayer } from "@alchemy.run/cloudflare/Workers/CloudflareTracer";
import { expect, it } from "@effect/vitest";

import { compatibility } from "../../src/compatibility.ts";
import { OnboardingEventTracer, OnboardingTelemetry } from "../../src/onboarding/OnboardingTelemetry.ts";

const canary = "TELEMETRYCANARY";

const collecting = (tracer: Tracer.Tracer, spans: globalThis.Array<Tracer.Span>) =>
  Tracer.make({
    span: (options) => {
      const span = tracer.span(options);
      spans.push(span);

      return span;
    },
    context: tracer.context,
  });

const tracerOf = (tracerLayer: Layer.Layer<never>) =>
  Effect.map(Layer.build(tracerLayer), (context) => Context.get(context, Tracer.Tracer));

const eventTracer = tracerOf(OnboardingEventTracer);

const downstreamEnds = Effect.gen(function* () {
  const cloudflareTracer = yield* tracerOf(cloudflareTracerLayer);
  const samples: globalThis.Array<Tracer.Span> = [];
  yield* Effect.void.pipe(
    Effect.withSpan("sample"),
    Effect.provideService(Tracer.Tracer, collecting(cloudflareTracer, samples)),
  );
  const sample = yield* Effect.fromOption(Array.head(samples));
  const cloudflareSpan: { end: Tracer.Span["end"] } = Object.getPrototypeOf(sample);
  const cloudflareEnd = cloudflareSpan.end;
  const nativeSpan: { readonly end: Tracer.Span["end"] } = Tracer.NativeSpan.prototype;
  const nativeEnd = nativeSpan.end;
  const ended: globalThis.Array<unknown> = [];

  const counting: Tracer.Span["end"] = function (this: Tracer.Span, endTime, exit) {
    ended.push(this);
    cloudflareEnd.call(this, endTime, exit);
  };

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      cloudflareSpan.end = counting;
    }),
    () =>
      Effect.sync(() => {
        cloudflareSpan.end = cloudflareEnd;
      }),
  );

  return {
    completionsOf: (spans: ReadonlyArray<Tracer.Span>) =>
      Array.map(spans, (span) => Array.filter(ended, (each) => each === span).length),
    prototypesUnchanged: () => cloudflareSpan.end === counting && nativeSpan.end === nativeEnd,
  };
});

const plainTracer = Tracer.make({ span: (options) => new Tracer.NativeSpan(options) });

const exitOf = ({ status }: Tracer.Span) =>
  Predicate.isTagged(status, "Ended") ? Option.some(status.exit) : Option.none();

const markerError = () => {
  const error = { profile: { displayName: canary } };
  Object.defineProperty(error, "_tag", { value: "MaintenanceUnauthorized", enumerable: true });
  Object.defineProperty(error, "hidden", { value: canary, enumerable: false });
  Reflect.set(error, Symbol("marker"), new Map([[canary, new Set([canary])]]));

  return error;
};

const payloadsOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(exit)
    ? [exit.value]
    : Array.map(exit.cause.reasons, (reason) =>
        Predicate.isTagged(reason, "Fail")
          ? reason.error
          : Predicate.isTagged(reason, "Die")
            ? reason.defect
            : reason.fiberId,
      );

const fixedFailure = Cause.makeFailReason("Failure");

const fixedDefect = Cause.makeDieReason("Defect");

it.effect("ends each event span with only its outcome, and hands the caller its own result and failures", () =>
  Effect.gen(function* () {
    const ends = yield* downstreamEnds;
    const tracer = yield* eventTracer;
    const spans: globalThis.Array<Tracer.Span> = [];
    const failure = markerError();
    const defect = new Error(canary);

    const results = yield* Effect.all(
      {
        succeeded: Effect.succeed({ profile: { displayName: canary } }).pipe(Effect.withSpan("succeeded"), Effect.exit),
        failed: Effect.fail(failure).pipe(Effect.withSpan("failed"), Effect.exit),
        died: Effect.die(defect).pipe(Effect.withSpan("died"), Effect.exit),
        interrupted: Effect.interrupt.pipe(Effect.withSpan("interrupted"), Effect.exit),
        mixed: Effect.failCause(
          Cause.fromReasons([Cause.makeFailReason(failure), Cause.makeDieReason(defect), Cause.makeInterruptReason(7)]),
        ).pipe(Effect.withSpan("mixed"), Effect.exit),
      },
      { concurrency: 1 },
    ).pipe(Effect.provideService(Tracer.Tracer, collecting(tracer, spans)));

    const interruptedBy = Exit.isFailure(results.interrupted)
      ? Array.map(results.interrupted.cause.reasons, (reason) =>
          Predicate.isTagged(reason, "Interrupt") ? reason.fiberId : undefined,
        )
      : [];

    const spanExits = Record.fromEntries(Array.map(spans, (span) => [span.name, Option.getOrUndefined(exitOf(span))]));

    expect({
      results: {
        succeeded: results.succeeded,
        failed: payloadsOf(results.failed),
        died: payloadsOf(results.died),
        mixed: payloadsOf(results.mixed),
      },
      spanExits,
      voidSuccess: spanExits.succeeded === Exit.void,
      completions: ends.completionsOf(spans),
      prototypesUnchanged: ends.prototypesUnchanged(),
    }).toStrictEqual({
      results: {
        succeeded: Exit.succeed({ profile: { displayName: canary } }),
        failed: [failure],
        died: [defect],
        mixed: [failure, defect, 7],
      },
      spanExits: {
        succeeded: Exit.void,
        failed: Exit.failCause(Cause.fromReasons([fixedFailure])),
        died: Exit.failCause(Cause.fromReasons([fixedDefect])),
        interrupted: Exit.failCause(Cause.fromReasons(Array.map(interruptedBy, Cause.makeInterruptReason))),
        mixed: Exit.failCause(Cause.fromReasons([fixedFailure, fixedDefect, Cause.makeInterruptReason(7)])),
      },
      voidSuccess: true,
      completions: [1, 1, 1, 1, 1],
      prototypesUnchanged: true,
    });
    expect(interruptedBy).toHaveLength(1);
    expect(payloadsOf(results.failed)[0]).toBe(failure);
    expect(payloadsOf(results.mixed)[1]).toBe(defect);
  }).pipe(Effect.scoped),
);

it.effect("projects only the Exit: a span outside it keeps its own, and attributes inside it stay as written", () =>
  Effect.gen(function* () {
    const tracer = yield* eventTracer;
    const cloudflareTracer = yield* tracerOf(cloudflareTracerLayer);
    const inside: globalThis.Array<Tracer.Span> = [];
    const outside: globalThis.Array<Tracer.Span> = [];
    const outsideCloudflare: globalThis.Array<Tracer.Span> = [];
    const failure = markerError();

    const annotated = Effect.fail(failure).pipe(
      Effect.tapError(() => Effect.annotateCurrentSpan({ control: { displayName: canary } })),
      Effect.withSpan("annotated"),
      Effect.exit,
    );

    yield* annotated.pipe(Effect.provideService(Tracer.Tracer, collecting(tracer, inside)));
    yield* annotated.pipe(Effect.provideService(Tracer.Tracer, collecting(plainTracer, outside)));
    yield* annotated.pipe(Effect.provideService(Tracer.Tracer, collecting(cloudflareTracer, outsideCloudflare)));

    const [insideSpan] = inside;
    const [outsideSpan] = outside;
    const [outsideCloudflareSpan] = outsideCloudflare;

    expect({
      insideExit: Option.flatMap(Option.fromNullishOr(insideSpan), exitOf),
      insideAttribute: insideSpan?.attributes.get("control"),
      outsideExit: Option.map(Option.flatMap(Option.fromNullishOr(outsideSpan), exitOf), payloadsOf),
      outsideCloudflareExit: Option.map(
        Option.flatMap(Option.fromNullishOr(outsideCloudflareSpan), exitOf),
        payloadsOf,
      ),
    }).toStrictEqual({
      insideExit: Option.some(Cause.fromReasons([fixedFailure]).pipe(Exit.failCause)),
      insideAttribute: { displayName: canary },
      outsideExit: Option.some([failure]),
      outsideCloudflareExit: Option.some([failure]),
    });
  }).pipe(Effect.scoped),
);

it.effect("keeps a logged cause out of every span event, and the event and its other attributes as written", () =>
  Effect.gen(function* () {
    const tracer = yield* eventTracer;
    const spans: globalThis.Array<Tracer.Span> = [];

    yield* Effect.logError("Domain: a request failed with an undeclared error", Cause.die(new Error(canary))).pipe(
      Effect.annotateLogs({ "domain.rpc": "ResolveAccountResolution" }),
      Effect.withSpan("logged"),
      Effect.provideService(Tracer.Tracer, collecting(tracer, spans)),
    );

    const events = Array.flatMap(spans, (span) =>
      span instanceof Tracer.NativeSpan ? Array.map(span.events, ([name, , attributes]) => ({ name, attributes })) : [],
    );

    expect(
      Array.map(events, ({ name, attributes }) => ({
        name,
        keys: Array.sort(Record.keys(attributes), String.Order),
        rpc: attributes["domain.rpc"],
      })),
    ).toStrictEqual([
      {
        name: "Domain: a request failed with an undeclared error",
        keys: ["domain.rpc", "effect.fiberId", "effect.logLevel"],
        rpc: "ResolveAccountResolution",
      },
    ]);
  }).pipe(Effect.scoped),
);

it.effect("returns the Cloudflare tracer's own spans, with their parents, and keeps its context hook", () =>
  Effect.gen(function* () {
    const ends = yield* downstreamEnds;
    const invocation = new AsyncLocalStorage<string>();
    yield* Effect.sync(() => invocation.enterWith("event-a"));
    const tracer = yield* eventTracer;
    yield* Effect.sync(() => invocation.enterWith("elsewhere"));
    const spans: globalThis.Array<Tracer.Span> = [];

    const storeInside = yield* Effect.sync(() => invocation.getStore()).pipe(
      Effect.withSpan("child"),
      Effect.withSpan("parent"),
      Effect.provideService(Tracer.Tracer, collecting(tracer, spans)),
    );

    const CloudflareSpan = spans[0]?.constructor;
    const child = Array.findFirst(spans, ({ name }) => name === "child");
    const parent = Array.findFirst(spans, ({ name }) => name === "parent");

    expect({
      storeInside,
      storeAfter: invocation.getStore(),
      cloudflareClass: CloudflareSpan?.name,
      everyIsCloudflare: Array.every(spans, (span) => CloudflareSpan !== undefined && span instanceof CloudflareSpan),
      directSubclassInstance: Array.every(
        spans,
        (span) => Object.getPrototypeOf(Object.getPrototypeOf(span)) === Tracer.NativeSpan.prototype,
      ),
      contextHook: Predicate.isFunction(tracer.context),
      asyncContext: Array.map(
        spans,
        (span) =>
          Predicate.hasProperty(span, "asyncContext") &&
          Predicate.hasProperty(span.asyncContext, "run") &&
          Predicate.isFunction(span.asyncContext.run),
      ),
      childOfParent: Option.exists(child, (found) =>
        Option.exists(parent, (span) => Option.contains(found.parent, span)),
      ),
      completions: ends.completionsOf(spans),
      prototypesUnchanged: ends.prototypesUnchanged(),
      ended: Array.map(spans, ({ status }) => status._tag),
    }).toStrictEqual({
      storeInside: "elsewhere",
      storeAfter: "elsewhere",
      cloudflareClass: "Span",
      everyIsCloudflare: true,
      directSubclassInstance: true,
      contextHook: true,
      asyncContext: [true, true],
      childOfParent: true,
      completions: [1, 1],
      prototypesUnchanged: true,
      ended: ["Ended", "Ended"],
    });
  }).pipe(Effect.scoped),
);

it.effect("the Onboarding registration gives every event a tracer that ends spans with only their outcome", () =>
  Effect.gen(function* () {
    const runtime: Alchemy.BaseRuntimeContext = {
      Type: "Cloudflare.Worker",
      id: "Onboarding",
      env: {},
      get: () => Effect.die("the registration reads no runtime value"),
      set: (id) => Effect.succeed(id),
    };

    yield* Layer.build(OnboardingTelemetry.pipe(Layer.provide(Layer.succeed(Alchemy.RuntimeContext, runtime))));
    const scope = yield* Effect.scope;
    const event = yield* Alchemy.Telemetry.buildEventTelemetry(Context.empty(), scope, runtime.telemetry, Layer.empty);
    const spans: globalThis.Array<Tracer.Span> = [];
    const failure = markerError();

    const results = yield* Effect.all(
      {
        succeeded: Effect.succeed({ profile: { displayName: canary } }).pipe(Effect.withSpan("succeeded"), Effect.exit),
        failed: Effect.fail(failure).pipe(Effect.withSpan("failed"), Effect.exit),
      },
      { concurrency: 1 },
    ).pipe(Effect.provideService(Tracer.Tracer, collecting(Context.get(event, Tracer.Tracer), spans)));

    expect({
      results: { succeeded: results.succeeded, failed: payloadsOf(results.failed) },
      spanExits: Record.fromEntries(Array.map(spans, (span) => [span.name, Option.getOrUndefined(exitOf(span))])),
    }).toStrictEqual({
      results: { succeeded: Exit.succeed({ profile: { displayName: canary } }), failed: [failure] },
      spanExits: { succeeded: Exit.void, failed: Exit.failCause(Cause.fromReasons([fixedFailure])) },
    });
  }).pipe(Effect.scoped),
);

class AccountUpdateFailed extends Schema.TaggedError<AccountUpdateFailed, { readonly brand: unique symbol }>()(
  "AccountUpdateFailed",
  {
    profile: Schema.Struct({ displayName: Schema.String }),
  },
) {}

class StorageFault {
  readonly detail = canary;
}

it.effect("hands every logger of an Onboarding event each logged reason's tag or class, never its value", () =>
  Effect.gen(function* () {
    const runtime: Alchemy.BaseRuntimeContext = {
      Type: "Cloudflare.Worker",
      id: "Onboarding",
      env: {},
      get: () => Effect.die("the registration reads no runtime value"),
      set: (id) => Effect.succeed(id),
    };

    const lines: globalThis.Array<{
      readonly level: string;
      readonly message: unknown;
      readonly reasons: ReadonlyArray<readonly [string, unknown]>;
      readonly annotations: unknown;
    }> = [];

    const console = Logger.make(({ logLevel, message, cause, fiber }) => {
      lines.push({
        level: logLevel,
        message,
        reasons: Array.map(cause.reasons, (reason) => [
          reason._tag,
          Predicate.isTagged(reason, "Fail") ? reason.error : Predicate.isTagged(reason, "Die") ? reason.defect : null,
        ]),
        annotations: fiber.getRef(References.CurrentLogAnnotations),
      });
    });

    yield* Layer.build(OnboardingTelemetry.pipe(Layer.provide(Layer.succeed(Alchemy.RuntimeContext, runtime))));
    const scope = yield* Effect.scope;

    const event = yield* Alchemy.Telemetry.buildEventTelemetry(
      Context.empty(),
      scope,
      runtime.telemetry,
      Layer.empty,
    ).pipe(Effect.provideService(Logger.CurrentLoggers, new Set([console])));

    yield* Effect.all(
      [
        Effect.logError(
          "Domain: a request failed with an undeclared error",
          Cause.fromReasons([
            Cause.makeDieReason(new Error(`{"profile":{"displayName":"${canary}"}}`)),
            Cause.makeFailReason(AccountUpdateFailed.make({ profile: { displayName: canary } })),
            Cause.makeDieReason({ kind: "synthetic", detail: canary }),
            Cause.makeDieReason(new StorageFault()),
            Cause.makeDieReason(canary),
            Cause.makeInterruptReason(7),
          ]),
        ).pipe(Effect.annotateLogs({ "domain.rpc": "ResolveAccountResolution" })),
        Effect.logInfo("Client maintenance admitted"),
      ],
      { concurrency: 1 },
    ).pipe(Effect.provide(event), Effect.provideService(Logger.CurrentLoggers, new Set([console])));

    const written = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(lines);

    expect({ lines, carriesCanary: String.includes(canary)(written) }).toStrictEqual({
      lines: [
        {
          level: "Error",
          message: ["Domain: a request failed with an undeclared error"],
          reasons: [
            ["Die", "Error (defect, value redacted)"],
            ["Fail", "AccountUpdateFailed (failure, value redacted)"],
            ["Die", "Object (defect, value redacted)"],
            ["Die", "StorageFault (defect, value redacted)"],
            ["Die", "unnamed value (defect, value redacted)"],
            ["Interrupt", null],
          ],
          annotations: { "domain.rpc": "ResolveAccountResolution" },
        },
        { level: "Info", message: ["Client maintenance admitted"], reasons: [], annotations: {} },
      ],
      carriesCanary: false,
    });
  }).pipe(Effect.scoped),
);

it("pins a compatibility date at or after Cloudflare's tracing support", () => {
  expect(compatibility.date >= Cloudflare.Workers.MIN_CLOUDFLARE_TRACING_DATE).toBe(true);
});
