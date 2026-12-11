import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Match from "effect/Match";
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
import { Platform } from "@alchemy.run/domain/Platform";
import { expect, it } from "@effect/vitest";

import { AccountStatus } from "@pourover/onboarding/AccountStatus.external";
import { accountCaseTimings } from "@pourover/onboarding/Client/AccountCase";
import { CaseStore } from "@pourover/onboarding/Client/CaseStore.external";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { ActorLookup } from "../../src/auth/ActorLookup.ts";
import { compatibility } from "../../src/compatibility.ts";
import { AccountCaseAlertLive } from "../../src/onboarding/AccountCaseAlert.ts";
import { composeOnboarding } from "../../src/onboarding/composeOnboarding.ts";
import * as OnboardingTelemetry from "../../src/onboarding/OnboardingTelemetry.ts";
import * as InProcessCloudflare from "../support/InProcessCloudflare.ts";

type ReasonPair = readonly [string, string];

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

const eventTracer = tracerOf(OnboardingTelemetry.OnboardingEventTracer);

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

const exitOf = (span: Tracer.Span) =>
  Predicate.isTagged(span.status, "Ended") ? Option.some(span.status.exit) : Option.none();

const markerError = () => {
  const error = { profile: { displayName: canary } };
  Object.defineProperty(error, "_tag", { value: "MaintenanceUnauthorized", enumerable: true });
  Object.defineProperty(error, "hidden", { value: canary, enumerable: false });
  Reflect.set(error, Symbol("marker"), new Map([[canary, new Set([canary])]]));

  return error;
};

const reasonTextOf = (reason: Cause.Reason<unknown>): string =>
  Match.valueTags(reason, {
    Fail: (fail) => globalThis.String(fail.error),
    Die: (die) => globalThis.String(die.defect),
    Interrupt: () => "Interrupt",
  });

const payloadsOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(exit)
    ? [exit.value]
    : Array.map(
        exit.cause.reasons,
        Match.typeTags<Cause.Reason<unknown>>()({
          Fail: (fail) => fail.error,
          Die: (die) => die.defect,
          Interrupt: (interrupt) => interrupt.fiberId,
        }),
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
      insideExit: Function.pipe(Option.fromNullishOr(insideSpan), Option.flatMap(exitOf)),
      insideAttribute: insideSpan?.attributes.get("control"),
      outsideExit: Function.pipe(Option.fromNullishOr(outsideSpan), Option.flatMap(exitOf), Option.map(payloadsOf)),
      outsideCloudflareExit: Function.pipe(
        Option.fromNullishOr(outsideCloudflareSpan),
        Option.flatMap(exitOf),
        Option.map(payloadsOf),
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
      Array.map(events, (event) => ({
        name: event.name,
        keys: Array.sort(Record.keys(event.attributes), String.Order),
        rpc: event.attributes["domain.rpc"],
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
    const maybeChild = Array.findFirst(spans, (span) => span.name === "child");
    const maybeParent = Array.findFirst(spans, (span) => span.name === "parent");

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
      childOfParent: Option.exists(maybeChild, (found) =>
        Option.exists(maybeParent, (span) => Option.contains(found.parent, span)),
      ),
      completions: ends.completionsOf(spans),
      prototypesUnchanged: ends.prototypesUnchanged(),
      ended: Array.map(spans, (span) => span.status._tag),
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

    yield* Layer.build(
      OnboardingTelemetry.OnboardingTelemetry.pipe(Layer.provide(Layer.succeed(Alchemy.RuntimeContext, runtime))),
    );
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

    const console = Logger.make((options) => {
      lines.push({
        level: options.logLevel,
        message: options.message,
        reasons: Array.map(options.cause.reasons, (reason) => [
          reason._tag,
          Match.valueTags(reason, {
            Fail: (fail) => fail.error,
            Die: (die) => die.defect,
            Interrupt: () => null,
          }),
        ]),
        annotations: options.fiber.getRef(References.CurrentLogAnnotations),
      });
    });

    yield* Layer.build(
      OnboardingTelemetry.OnboardingTelemetry.pipe(Layer.provide(Layer.succeed(Alchemy.RuntimeContext, runtime))),
    );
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

    const written = yield* Function.pipe(lines, Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown)));

    expect({
      lines: Array.map(lines, (line) => ({
        ...line,
        reasons: Array.map(line.reasons, ([tag, value]) => [
          tag,
          Predicate.isString(value) ? Option.getOrUndefined(Array.head(String.split(value, "\n"))) : value,
          Predicate.isString(value) && Function.pipe(value, String.includes("\n    at ")),
        ]),
      })),
      carriesCanary: Function.pipe(written, String.includes(canary)),
    }).toStrictEqual({
      lines: [
        {
          level: "Error",
          message: ["Domain: a request failed with an undeclared error"],
          reasons: [
            ["Die", "Error (defect, value redacted)", true],
            ["Fail", "AccountUpdateFailed (failure, value redacted)", true],
            ["Die", "Object (defect, value redacted)", false],
            ["Die", "StorageFault (defect, value redacted)", false],
            ["Die", "unnamed value (defect, value redacted)", false],
            ["Interrupt", null, false],
          ],
          annotations: { "domain.rpc": "ResolveAccountResolution" },
        },
        { level: "Info", message: ["Client maintenance admitted"], reasons: [], annotations: {} },
      ],
      carriesCanary: false,
    });
  }).pipe(Effect.scoped),
);

it.effect(
  "keeps only validated stack frames after the exact Error header, and drops non-V8, mutated or data-bearing stacks",
  () =>
    Effect.gen(function* () {
      const reasons: globalThis.Array<ReasonPair> = [];

      const capture = Logger.make((options) => {
        for (const reason of options.cause.reasons) {
          if (Predicate.isTagged(reason, "Fail") && Predicate.isString(reason.error)) {
            reasons.push(["Fail", reason.error]);
          } else if (Predicate.isTagged(reason, "Die") && Predicate.isString(reason.defect)) {
            reasons.push(["Die", reason.defect]);
          }
        }
      });

      const multiLine = new Error(`bad profile\n    at ${canary} (fake.ts:1:1)\nmore ${canary}`);

      const nonV8 = new Error(canary);
      nonV8.stack = `Error: ${canary}\n${canary} not a frame`;

      const defined = new Error("defined");
      Object.defineProperty(defined, "stack", {
        value: "Error: defined\n    at forged (forged.ts:1:1)",
        configurable: true,
      });

      const mutated = new Error(`first ${canary}`);
      void mutated.stack;
      mutated.message = "changed";

      const urlFrame = new Error("url");
      urlFrame.stack = `Error: url\n    at load (https://example.com/?token=${canary}:1:1)`;

      const spaceFrame = new Error("space");
      spaceFrame.stack = `Error: space\n    at Object.${canary} Name (file.ts:1:1)`;

      const schemaDecodeExit = yield* Function.pipe(
        { displayName: canary, countryCode: 123 },
        Schema.decodeUnknownEffect(Schema.Struct({ displayName: Schema.String, countryCode: Schema.String })),
        Effect.orDie,
        Effect.withSpan("telemetry.schemaDecode"),
        Effect.exit,
      );

      const schemaCause = Exit.isFailure(schemaDecodeExit) ? schemaDecodeExit.cause : Cause.empty;

      const redactedContext = yield* Layer.build(
        OnboardingTelemetry.OnboardingLogCauses.pipe(
          Layer.provide(Layer.succeed(Logger.CurrentLoggers, new Set([capture]))),
        ),
      );

      yield* Effect.all(
        [
          Effect.logError("multiLine", Cause.die(multiLine)),
          Effect.logError("nonV8", Cause.die(nonV8)),
          Effect.logError("defined", Cause.die(defined)),
          Effect.logError("mutated", Cause.die(mutated)),
          Effect.logError("urlFrame", Cause.die(urlFrame)),
          Effect.logError("spaceFrame", Cause.die(spaceFrame)),
          Effect.logError("schema", schemaCause),
        ],
        { concurrency: 1 },
      ).pipe(Effect.provideContext(redactedContext));

      const [multiLineOut, nonV8Out, definedOut, mutatedOut, urlOut, spaceOut, schemaOut] = reasons;

      const allText = Function.pipe(
        reasons,
        Array.map(([, text]) => text),
        Array.join("\n---\n"),
      );

      expect({
        multiLineHeader: Option.getOrUndefined(Array.head(String.split(multiLineOut?.[1] ?? "", "\n"))),
        multiLineHasTestFrame: Function.pipe(multiLineOut?.[1] ?? "", String.includes("OnboardingTelemetry.test.ts")),
        nonV8: nonV8Out,
        defined: definedOut,
        mutated: mutatedOut,
        url: urlOut,
        space: spaceOut,
        schemaHeader: Option.getOrUndefined(Array.head(String.split(schemaOut?.[1] ?? "", "\n"))),
        schemaHasSpanFrame: Function.pipe(schemaOut?.[1] ?? "", String.includes("    at telemetry.schemaDecode (")),
        carriesCanary: Function.pipe(allText, String.includes(canary)),
      }).toStrictEqual({
        multiLineHeader: "Error (defect, value redacted)",
        multiLineHasTestFrame: true,
        nonV8: ["Die", "Error (defect, value redacted)"],
        defined: ["Die", "Error (defect, value redacted)"],
        mutated: ["Die", "Error (defect, value redacted)"],
        url: ["Die", "Error (defect, value redacted)"],
        space: ["Die", "Error (defect, value redacted)"],
        schemaHeader: "SchemaError (defect, value redacted)",
        schemaHasSpanFrame: true,
        carriesCanary: false,
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "logs the inner tag or class, block and code location for failures inside onboarding Durable Objects, with no canary in logs or span events",
  () =>
    Effect.gen(function* () {
      const captured: globalThis.Array<{
        readonly level: string;
        readonly message: ReadonlyArray<string>;
        readonly reasons: ReadonlyArray<ReasonPair>;
        readonly annotations: Readonly<globalThis.Record<string, unknown>>;
      }> = [];

      const capture = Logger.make((options) => {
        captured.push({
          level: options.logLevel,
          message: Array.map(Array.ensure(options.message), globalThis.String),
          reasons: Array.map(options.cause.reasons, (reason) => [reason._tag, reasonTextOf(reason)]),
          annotations: options.fiber.getRef(References.CurrentLogAnnotations),
        });
      });

      const tracer = yield* eventTracer;
      const spans: globalThis.Array<Tracer.Span> = [];

      const sam = UserId.make("u-telemetry-sam");
      const asSam = { headers: { cookie: `session=${sam}` } };
      const faults: globalThis.Array<"tagged" | "plain"> = ["tagged", "plain"];
      let faultViewOnce = true;

      const FaultingBlocks = Layer.effect(
        Platform,
        Effect.map(Platform, (platform) =>
          Platform.of({
            ...platform,
            model: (model) =>
              Effect.map(platform.model(model), (host) => ({
                ...host,
                aggregate: (aggregate, kit) =>
                  host.aggregate(aggregate, {
                    ...kit,
                    handle: (input) => {
                      const next = faults.shift();

                      if (next === "tagged") {
                        return Effect.die(AccountUpdateFailed.make({ profile: { displayName: canary } })).pipe(
                          Effect.withSpan("test.taggedFault"),
                        );
                      }

                      if (next === "plain") {
                        return Effect.die({ kind: "synthetic-plain", detail: canary }).pipe(
                          Effect.withSpan("test.plainFault"),
                        );
                      }

                      return kit.handle(input);
                    },
                  }),
                view: (view, kit) =>
                  host.view(view, {
                    ...kit,
                    apply: (key, snapshot, deliveries) => {
                      if (faultViewOnce) {
                        faultViewOnce = false;

                        return Effect.die(new StorageFault()).pipe(Effect.withSpan("test.viewFault"));
                      }

                      return kit.apply(key, snapshot, deliveries);
                    },
                  }),
              })),
          }),
        ),
      );

      const adapters = Layer.mergeAll(
        Layer.succeed(ActorLookup, {
          getActor: (input) =>
            Effect.succeed(
              input.cookie === `session=${sam}` ? ({ userId: sam, role: "client", status: "created" } as const) : null,
            ),
        }),
        ReminderOffsets.layer,
        AccountCaseAlertLive,
        ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
        Layer.mock(AccountStatus, {}),
        Layer.mock(CaseStore, {}),
      );

      const redactedLoggers = OnboardingTelemetry.OnboardingLogCauses.pipe(
        Layer.provide(Layer.succeed(Logger.CurrentLoggers, new Set([capture]))),
      );

      const traced = Layer.succeed(Tracer.Tracer, collecting(tracer, spans));

      const world = composeOnboarding("retry", accountCaseTimings).pipe(
        Layer.provide(adapters),
        Layer.provide(FaultingBlocks),
        Layer.provideMerge(InProcessCloudflare.layerWith({ allowGateDefects: true })),
        Layer.provideMerge(redactedLoggers),
        Layer.provideMerge(traced),
      );

      const worldContext = yield* Layer.build(world);

      const corruptMeta = yield* Function.pipe(
        `{"state":{"_tag":"ReadyToSubmit","profile":{"displayName":"${canary}","countryCode":123}},"version":1}`,
        Schema.decodeEffect(Schema.fromJsonString(Schema.Json)),
      );

      yield* Effect.gen(function* () {
        const api = yield* ClientOnboardingApi.clientInProcess;
        const clock = yield* InProcessCloudflare.HostClock;
        const queues = yield* InProcessCloudflare.HostQueues;

        // 1. Tagged error inside aggregate.handle
        yield* Effect.exit(api.StartOnboarding({ userId: sam }, asSam));

        // 2. Plain thrown object inside aggregate.handle
        yield* Effect.exit(api.StartOnboarding({ userId: sam }, asSam));

        // 3. Plant a corrupt queue lease on Reminders before the first real command delivers to it -> QueueLeaseCorrupt
        yield* queues.writeLeaseOnce({
          object: `Onboarding.Domain/Onboarding.RemindersPolicy/ClientOnboarding/${sam}`,
          queue: "inbox",
          step: "listRows",
          when: "before",
          lease: "corrupt-lease",
        });
        yield* api.StartOnboarding({ userId: sam }, asSam);
        yield* clock.advanceBy({ duration: Duration.seconds(1) });

        // 4. Corrupt stored aggregate state holding a canary profile -> real SchemaError on next command
        yield* queues.writeKey({
          object: `Onboarding.Domain/Onboarding.ClientOnboardingAggregate/${sam}`,
          key: "meta",
          value: corruptMeta,
        });
        yield* Effect.exit(
          api.SaveProfile({ userId: sam, profile: { displayName: canary, countryCode: "MT" } }, asSam),
        );
      }).pipe(Effect.provideContext(worldContext));

      const objectLines = Array.filter(captured, (entry) => entry.message[0] === "Domain object call failed");
      const alarmLines = Array.filter(captured, (entry) => entry.message[0] === "Durable Object alarm callback failed");

      const firstLineOf = (text: string) => Option.getOrUndefined(Array.head(String.split(text, "\n")));
      const hasFrame = (text: string) => Function.pipe(text, String.includes("\n    at "));

      const spanEvents = Array.flatMap(spans, (span) =>
        span instanceof Tracer.NativeSpan
          ? Array.map(span.events, ([name, , attributes]) => ({ name, attributes }))
          : [],
      );

      const logsJson = yield* Function.pipe(captured, Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown)));
      const eventsJson = yield* Function.pipe(spanEvents, Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown)));

      expect({
        objectFailures: Array.map(objectLines, (entry) => ({
          block: entry.annotations["domain.block"],
          name: entry.annotations["domain.name"],
          operation: entry.annotations["domain.operation"],
          reason: firstLineOf(entry.reasons[0]?.[1] ?? ""),
          hasFrame: hasFrame(entry.reasons[0]?.[1] ?? ""),
        })),
        corruptLeaseAlarm: Array.some(alarmLines, (entry) =>
          Array.some(
            entry.reasons,
            ([, text]) =>
              Function.pipe(text, String.startsWith("QueueLeaseCorrupt (")) &&
              Function.pipe(text, String.includes("policy Onboarding.RemindersPolicy")) &&
              hasFrame(text),
          ),
        ),
        carriesCanaryInLogs: Function.pipe(logsJson, String.includes(canary)),
        carriesCanaryInSpanEvents: Function.pipe(eventsJson, String.includes(canary)),
      }).toStrictEqual({
        objectFailures: [
          {
            block: "aggregate",
            name: "ClientOnboarding",
            operation: "handle",
            reason: "AccountUpdateFailed (defect, value redacted)",
            hasFrame: true,
          },
          {
            block: "aggregate",
            name: "ClientOnboarding",
            operation: "handle",
            reason: "Object (defect, value redacted)",
            hasFrame: true,
          },
          {
            block: "view",
            name: "ClientProgress",
            operation: "apply",
            reason: "StorageFault (defect, value redacted)",
            hasFrame: true,
          },
          {
            block: "aggregate",
            name: "ClientOnboarding",
            operation: "handle",
            reason: "SchemaError (defect, value redacted)",
            hasFrame: true,
          },
        ],
        corruptLeaseAlarm: true,
        carriesCanaryInLogs: false,
        carriesCanaryInSpanEvents: false,
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "keeps V8 frames across Effect combinators and Promise.all, and handles Errors with non-string name or message",
  () =>
    Effect.gen(function* () {
      const reasons: globalThis.Array<ReasonPair> = [];

      const capture = Logger.make((options) => {
        for (const reason of options.cause.reasons) {
          reasons.push([reason._tag, reasonTextOf(reason)]);
        }
      });

      const flatMapExit = yield* Effect.succeed(1).pipe(
        Effect.flatMap(() => Effect.die(new Error(`flatMap failure for ${canary}`))),
        Effect.exit,
      );

      const catchExit = yield* Effect.fail("boom").pipe(
        Effect.catch(() => Effect.die(new Error(`catch failure for ${canary}`))),
        Effect.exit,
      );

      const promiseAllCause = yield* Effect.promise(() =>
        Promise.all([
          Promise.resolve().then(() => Promise.reject(new Error(`promiseAll failure for ${canary}`))),
          Promise.resolve(1),
        ]).then(() => Cause.empty, Cause.die),
      );

      const badHeader = new Error(`hidden ${canary}`);
      Object.defineProperty(badHeader, "message", { value: undefined, configurable: true });

      const redactedContext = yield* Layer.build(
        OnboardingTelemetry.OnboardingLogCauses.pipe(
          Layer.provide(Layer.succeed(Logger.CurrentLoggers, new Set([capture]))),
        ),
      );

      yield* Effect.all(
        [
          Effect.logError("flatMap", Exit.isFailure(flatMapExit) ? flatMapExit.cause : Cause.empty),
          Effect.logError("catch", Exit.isFailure(catchExit) ? catchExit.cause : Cause.empty),
          Effect.logError("promiseAll", promiseAllCause),
          Effect.logError("badHeader", Cause.die(badHeader)),
        ],
        { concurrency: 1 },
      ).pipe(Effect.provideContext(redactedContext));

      const [flatMapOut, catchOut, promiseAllOut, badHeaderOut] = reasons;

      const allText = Function.pipe(
        reasons,
        Array.map(([, text]) => text),
        Array.join("\n---\n"),
      );

      expect({
        flatMapHasTestFrame: Function.pipe(flatMapOut?.[1] ?? "", String.includes("OnboardingTelemetry.test.ts")),
        catchHasTestFrame: Function.pipe(catchOut?.[1] ?? "", String.includes("OnboardingTelemetry.test.ts")),
        promiseAllHasTestFrame: Function.pipe(promiseAllOut?.[1] ?? "", String.includes("OnboardingTelemetry.test.ts")),
        promiseAllHasIndexFrame: Function.pipe(promiseAllOut?.[1] ?? "", String.includes("Promise.all (index 0)")),
        badHeader: badHeaderOut,
        carriesCanary: Function.pipe(allText, String.includes(canary)),
      }).toStrictEqual({
        flatMapHasTestFrame: true,
        catchHasTestFrame: true,
        promiseAllHasTestFrame: true,
        promiseAllHasIndexFrame: true,
        badHeader: ["Die", "Error (defect, value redacted)"],
        carriesCanary: false,
      });
    }).pipe(Effect.scoped),
);

it("pins a compatibility date at or after Cloudflare's tracing support", () => {
  expect(compatibility.date >= Cloudflare.Workers.MIN_CLOUDFLARE_TRACING_DATE).toBe(true);
});
