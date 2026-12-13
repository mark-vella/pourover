import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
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

import * as Cloudflare from "@alchemy.run/cloudflare";
// The per-event tracer `Cloudflare.Telemetry()` registers (@alchemy.run/cloudflare src/Workers/Telemetry.ts:240). It is
// internal at 2.0.0-beta.88 ("Not exported from the Cloudflare barrel", src/Workers/CloudflareTracer.ts:7) and loads
// through the package's "./*" export. OnboardingTelemetry.test.ts fails on the tracer's outcomes if it changes.
import { layer as cloudflareTracerLayer } from "@alchemy.run/cloudflare/Workers/CloudflareTracer";
import { Platform } from "@alchemy.run/domain/Platform";

type FailureOrDefectReason = Cause.Fail<unknown> | Cause.Die;

type DomainBlockContext = { readonly block: string; readonly route: string };

const diagnosticReason = (reason: Cause.Reason<unknown>): Cause.Reason<unknown> =>
  Match.valueTags(reason, {
    Fail: () => Cause.makeFailReason("Failure"),
    Die: () => Cause.makeDieReason("Defect"),
    Interrupt: (interrupt) => Cause.makeInterruptReason(interrupt.fiberId),
  });

const diagnosticExit = (exit: Exit.Exit<unknown, unknown>): Exit.Exit<unknown, unknown> =>
  Exit.isSuccess(exit) ? Exit.void : Exit.failCause(Cause.fromReasons(Array.map(exit.cause.reasons, diagnosticReason)));

/**
 * Layer that replaces span end exits with outcome-only markers and strips `effect.cause` from span events.
 *
 * **Details**
 *
 * Domain ends its decide span with the accepted state, saved profile included (@alchemy.run/domain
 * src/Kernel.ts:1710-1717, :1723), so every span ends with an Exit that keeps only its outcome. Domain also logs a request's
 * undeclared failure with its cause (@alchemy.run/domain src/internal.ts:38-54), which Effect's tracer logger copies
 * into an event of the current span (effect src/internal/effect.ts:7121-7139), so every event drops the cause.
 * {@link OnboardingLogCauses} keeps the cause's values out of the log line too.
 */
export const OnboardingEventTracer = Layer.effect(
  Tracer.Tracer,
  Effect.map(Tracer.Tracer, (downstream) =>
    Tracer.make({
      span: (options) => {
        const span = downstream.span(options);
        const end = span.end.bind(span);
        const event = span.event.bind(span);
        span.end = (endTime, exit) => end(endTime, diagnosticExit(exit));
        span.event = (name, startTime, attributes) =>
          event(name, startTime, attributes === undefined ? undefined : Record.remove(attributes, "effect.cause"));

        return span;
      },
      context: downstream.context,
    }),
  ),
).pipe(Layer.provide(cloudflareTracerLayer));

const Identifier = Schema.String.check(Schema.isPattern(/^[A-Za-z_$][\w$.]{0,63}$/));

const decodeIdentifier = Schema.decodeUnknownOption(Identifier);

const decodeName = Schema.decodeUnknownOption(Schema.Struct({ name: Identifier }));

// Names the code gives a value, never the value: its tag, an Error's class, or its constructor's name.
const kindOf = (reason: FailureOrDefectReason) => {
  const value = Predicate.isTagged(reason, "Fail") ? reason.error : reason.defect;

  return Function.pipe(
    Predicate.hasProperty(value, "_tag") && Predicate.isString(value._tag)
      ? decodeIdentifier(value._tag)
      : Option.none(),
    Option.orElse(() =>
      Predicate.isError(value) ? Option.map(decodeName(value), (decoded) => decoded.name) : Option.none(),
    ),
    Option.orElse(() =>
      Predicate.hasProperty(value, "constructor") &&
      Predicate.hasProperty(value.constructor, "name") &&
      Predicate.isString(value.constructor.name)
        ? decodeIdentifier(value.constructor.name)
        : Option.none(),
    ),
    Option.getOrElse(() => "unnamed value"),
  );
};

const MAX_STACK_FRAMES = 16;

// Strict V8 frame grammar: code locations only. Forbids http(s):// URLs, query strings, fragments, spaces, quotes and
// bare `@` addresses (allowing `@` only inside rooted `file:///...` or `/...` paths such as `.pnpm/@scope+pkg@ver/`).
const FRAME_LOCATION =
  "(?:<anonymous>|native|index \\d+|(?:(?:file:///|/|node:|cloudflare(?:-internal)?:)[A-Za-z0-9_./@+=-]+|[A-Za-z0-9_-]+(?:/[A-Za-z0-9_.-]+)*\\.[A-Za-z0-9]+):\\d+:\\d+)";

const EFFECT_SYMBOL = "~effect/[A-Za-z0-9_/-]+";

const FRAME_SEGMENT = `(?:#?[A-Za-z_$][A-Za-z0-9_$]{0,63}|<anonymous>|${EFFECT_SYMBOL})`;

const FRAME_FUNCTION = `(?:(?:async |new |get |set )?${FRAME_SEGMENT}(?:\\.${FRAME_SEGMENT})*(?: \\[as (?:[A-Za-z_$][A-Za-z0-9_$]{0,63}|${EFFECT_SYMBOL})\\])?)`;

const SafeV8Frame = Schema.String.check(
  Schema.isPattern(
    new RegExp(`^    at (?:(?:async )?${FRAME_LOCATION}|${FRAME_FUNCTION} \\(${FRAME_LOCATION}\\))$`, "u"),
  ),
);

const isSafeV8Frame = Schema.is(SafeV8Frame);

const SafeLocation = Schema.String.check(Schema.isPattern(new RegExp(`^${FRAME_LOCATION}$`, "u")));

const isSafeLocation = Schema.is(SafeLocation);

const SafeSpanName = Schema.String.check(Schema.isPattern(/^[A-Za-z_$][\w$.:-]{0,63}(?: \(definition\))?$/u));

const isSafeSpanName = Schema.is(SafeSpanName);

// V8 writes `${name}` when `message` is empty, while custom `Error.prepareStackTrace` hooks (such as Vitest's) may
// write `${name}: `; both are exact fixed-length headers by construction.
const errorHeadersOf = (error: Error): ReadonlyArray<string> => {
  if (error.name.length > 0 && error.message.length > 0) {
    return [`${error.name}: ${error.message}`];
  }

  if (error.name.length > 0) {
    return [error.name, `${error.name}: `];
  }

  return [error.message];
};

/**
 * Extracts validated V8 stack frames from a native Error without exposing its message body.
 *
 * **Details**
 *
 * Cuts the exact `${name}: ${message}` header by length rather than splitting on line breaks, so a multi-line message
 * (even one embedding fake `at` lines) can never pass the cut. Rejects the entire stack if `stack` is not a V8 accessor
 * property, does not begin with `${header}\n`, or contains any line outside the strict V8 frame grammar.
 */
const errorFrames = (error: Error): ReadonlyArray<string> => {
  const descriptor = Object.getOwnPropertyDescriptor(error, "stack");

  if (descriptor === undefined || descriptor.get === undefined) {
    return [];
  }

  const stack = error.stack;

  if (!Predicate.isString(stack) || !Predicate.isString(error.name) || !Predicate.isString(error.message)) {
    return [];
  }

  const maybeMatched = Array.findFirst(
    errorHeadersOf(error),
    (header) => stack === header || Function.pipe(stack, String.startsWith(`${header}\n`)),
  );

  if (Option.isNone(maybeMatched) || stack === maybeMatched.value) {
    return [];
  }

  const lines = Function.pipe(stack, String.slice(maybeMatched.value.length + 1), String.split("\n"));

  if (!Array.every(lines, isSafeV8Frame)) {
    return [];
  }

  return Array.take(lines, MAX_STACK_FRAMES);
};

const locationInFrame = (raw: string): Option.Option<string> => {
  const parens = /\(([^()]+)\)/u.exec(raw);
  const candidate = parens?.[1] ?? Function.pipe(raw, String.replace(/^at /u, ""));

  return isSafeLocation(candidate) ? Option.some(candidate) : Option.none();
};

const traceFrames = (reason: FailureOrDefectReason): ReadonlyArray<string> => {
  const maybeRoot = Context.getOption(Cause.reasonAnnotations(reason), Cause.StackTrace);

  if (Option.isNone(maybeRoot)) {
    return [];
  }

  const frames: globalThis.Array<string> = [];
  let current: Cause.StackTrace["Service"] | undefined = maybeRoot.value;

  while (current !== undefined && frames.length < MAX_STACK_FRAMES) {
    const { name } = current;

    if (isSafeSpanName(name)) {
      const raw = current.stack();
      const maybeLocation = Predicate.isString(raw) ? locationInFrame(raw) : Option.none();

      frames.push(
        Option.match(maybeLocation, {
          onNone: () => `    at ${name}`,
          onSome: (loc) => `    at ${name} (${loc})`,
        }),
      );
    }

    current = current.parent;
  }

  return frames;
};

const DomainRoute = Schema.String.check(Schema.isPattern(/^[A-Za-z][A-Za-z0-9_]*\.[A-Za-z][A-Za-z0-9_]*$/u));

const isDomainRoute = Schema.is(DomainRoute);

const classifyDomainRoute = (route: string): string => {
  if (Function.pipe(route, String.endsWith("Aggregate"))) {
    return "aggregate";
  }

  if (/View(?:V\d+)?$/u.test(route)) {
    return "view";
  }

  if (Function.pipe(route, String.endsWith("Policy"))) {
    return "policy";
  }

  if (/Projection(?:V\d+)?$/u.test(route)) {
    return "projection";
  }

  if (Function.pipe(route, String.endsWith("Stream"))) {
    return "stream";
  }

  if (Function.pipe(route, String.endsWith(".DomainDirectory"))) {
    return "directory";
  }

  if (Function.pipe(route, String.endsWith("Run"))) {
    return "backfill";
  }

  return "object";
};

/**
 * Extracts only the static Domain route prefix (`<Model>.<BlockClass>`) before the first `/` of a Durable Object's
 * name, never the key after `/`, and returns None for unrouted objects (whose name may be a user id).
 */
const domainBlockOf = (context: Context.Context<never>): Option.Option<DomainBlockContext> =>
  Option.flatMap(Context.getOption(context, Cloudflare.Workers.DurableObjectState), (state) => {
    const { name } = state.id;

    if (!Predicate.isString(name)) {
      return Option.none();
    }

    return Option.flatMap(Function.pipe(name, String.indexOf("/")), (slash) => {
      const route = Function.pipe(name, String.slice(0, slash));

      return isDomainRoute(route) ? Option.some({ block: classifyDomainRoute(route), route }) : Option.none();
    });
  });

const formatRedactedReason = (input: {
  readonly reason: FailureOrDefectReason;
  readonly label: "failure" | "defect";
  readonly maybeBlockContext: Option.Option<DomainBlockContext>;
}): string => {
  const { reason, label, maybeBlockContext } = input;
  const value = Predicate.isTagged(reason, "Fail") ? reason.error : reason.defect;

  const suffix = Option.match(maybeBlockContext, {
    onNone: () => `(${label}, value redacted)`,
    onSome: (domainBlock) => `(${label}, value redacted, in ${domainBlock.block} ${domainBlock.route})`,
  });

  const stackFrames = Predicate.isError(value) ? errorFrames(value) : [];
  const frames = Array.take([...stackFrames, ...traceFrames(reason)], MAX_STACK_FRAMES);
  const summary = `${kindOf(reason)} ${suffix}`;

  return Array.isReadonlyArrayEmpty(frames) ? summary : `${summary}\n${Array.join(frames, "\n")}`;
};

const redactedReason =
  (maybeBlockContext: Option.Option<DomainBlockContext>) =>
  (reason: Cause.Reason<unknown>): Cause.Reason<unknown> =>
    Match.valueTags(reason, {
      Fail: (fail) => Cause.makeFailReason(formatRedactedReason({ reason: fail, label: "failure", maybeBlockContext })),
      Die: (die) => Cause.makeDieReason(formatRedactedReason({ reason: die, label: "defect", maybeBlockContext })),
      Interrupt: (interrupt) => Cause.makeInterruptReason(interrupt.fiberId),
    });

/**
 * Layer that redacts logged failure and defect values to their tag or class name and validated stack frames.
 *
 * **Details**
 *
 * Domain logs a request's undeclared failure with its whole cause (@alchemy.run/domain src/internal.ts:38-54), and
 * Alchemy logs a failed alarm callback, durable callback or HTTP handler the same way
 * (alchemy src/Workers/Workerd/AlarmCallback.ts:568, src/Workers/StorageCallbacks.ts:160, src/HttpEffect.ts:81). A
 * defect's message can quote a decoded profile, so every logger of the event gets each reason's tag or class and
 * validated code locations in place of its value. Inside a routed Domain Durable Object, any line without a
 * `domain.block` annotation also names the object's static block kind and route. The message, level and annotations,
 * `domain.rpc` among them, stay.
 */
export const OnboardingLogCauses = Layer.effect(
  Logger.CurrentLoggers,
  Effect.map(Effect.service(Logger.CurrentLoggers), (loggers) => {
    const redacting = Logger.make<unknown, void>((options) => {
      const redacted = Array.isReadonlyArrayEmpty(options.cause.reasons)
        ? options
        : (() => {
            const annotations = options.fiber.getRef(References.CurrentLogAnnotations);

            const maybeBlockContext = Predicate.hasProperty(annotations, "domain.block")
              ? Option.none()
              : domainBlockOf(options.fiber.context);

            return {
              ...options,
              cause: Cause.fromReasons(Array.map(options.cause.reasons, redactedReason(maybeBlockContext))),
            };
          })();

      for (const logger of loggers) {
        logger.log(redacted);
      }
    });

    return new Set([redacting]);
  }),
);

type DomainBlockKind = "aggregate" | "decision" | "view" | "stream";

const logObjectFailure =
  (input: { readonly block: DomainBlockKind; readonly name: string; readonly operation: string }) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    effect.pipe(
      Effect.tapCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logError("Domain object call failed", cause).pipe(
              Effect.annotateLogs({
                "domain.block": input.block,
                "domain.name": input.name,
                "domain.operation": input.operation,
              }),
            ),
      ),
    );

/**
 * Layer that logs each Domain block call's cause inside its Durable Object before RPC defect stringification.
 *
 * **Details**
 *
 * Runs before Alchemy's `reportDefects` (`alchemy/src/Workers/ObjectHost.ts:165-170`) stringifies causes across the RPC
 * boundary. Alarm-driven operations (`kit.deliver`, policy `kit.run`, projection `kit.run`) already log their raw cause
 * inside the object through `AlarmCallback.ts:568` and are not logged twice. Runs under {@link OnboardingLogCauses} and
 * {@link OnboardingEventTracer}, so only the inner tag or class, static block annotations and validated stack frames
 * reach logs and no cause reaches span events.
 */
export const LogDomainObjectFailures = Layer.effect(
  Platform,
  Effect.map(Platform, (platform) =>
    Platform.of({
      ...platform,
      model: (model) =>
        platform.model(model).pipe(
          Effect.map((host) => {
            const { decision } = host;

            const base: typeof host = {
              ...host,
              aggregate: (aggregate, kit) => {
                const log = (operation: string) => logObjectFailure({ block: "aggregate", name: kit.name, operation });

                return host.aggregate(aggregate, {
                  ...kit,
                  handle: (input) => kit.handle(input).pipe(log("handle")),
                  seed: (input) => kit.seed(input).pipe(log("seed")),
                  record: (input) => kit.record(input).pipe(log("record")),
                  replay: (input) => kit.replay(input).pipe(log("replay")),
                  consumersOf: (id, rows) => kit.consumersOf(id, rows).pipe(log("consumersOf")),
                  rewrite: (run) => kit.rewrite(run).pipe(log("rewrite")),
                  revise: (id, root, changes) => kit.revise(id, root, changes).pipe(log("revise")),
                  reached: (id, events) => kit.reached(id, events).pipe(log("reached")),
                  rollup: (input) => kit.rollup(input).pipe(log("rollup")),
                  compactions: Array.map(kit.compactions, (compaction) => ({
                    ...compaction,
                    archive: (id, events) => compaction.archive(id, events).pipe(log("compaction")),
                  })),
                });
              },
              view: (view, kit) => {
                const log = (operation: string) => logObjectFailure({ block: "view", name: kit.name, operation });

                return host.view(view, {
                  ...kit,
                  apply: (key, snapshot, deliveries) => kit.apply(key, snapshot, deliveries).pipe(log("apply")),
                  refold: (key, cursor, rows) => kit.refold(key, cursor, rows).pipe(log("refold")),
                  recall: (key, revised, rows) => kit.recall(key, revised, rows).pipe(log("recall")),
                  revise: (key, root, changes) => kit.revise(key, root, changes).pipe(log("revise")),
                  history: (target, source, id, rows) => kit.history(target, source, id, rows).pipe(log("history")),
                  replay: (input) => kit.replay(input).pipe(log("replay")),
                  consumersOf: (id, rows) => kit.consumersOf(id, rows).pipe(log("consumersOf")),
                  push: (key, subscription, snapshot, entries) =>
                    kit.push(key, subscription, snapshot, entries).pipe(log("push")),
                });
              },
              stream: (stream, kit) => {
                const log = (operation: string) => logObjectFailure({ block: "stream", name: kit.name, operation });

                return host.stream(stream, {
                  ...kit,
                  push: (key, subscription, meta, entries, latest) =>
                    kit.push(key, subscription, meta, entries, latest).pipe(log("push")),
                });
              },
            };

            if (decision === undefined) {
              return base;
            }

            return {
              ...base,
              decision: (def, kit) => {
                const log = (operation: string) => logObjectFailure({ block: "decision", name: kit.name, operation });

                return decision(def, {
                  ...kit,
                  reads: (command) => kit.reads(command).pipe(log("reads")),
                  decide: (input) => kit.decide(input).pipe(log("decide")),
                });
              },
            };
          }),
        ),
    }),
  ),
);

/**
 * Telemetry layer that combines {@link OnboardingEventTracer} and {@link OnboardingLogCauses} for Onboarding Workers and Durable Objects.
 *
 * **Details**
 *
 * Alchemy's Worker and Durable Object bridges build this per event (alchemy src/Workers/WorkerBridge.ts:90,
 * src/Workers/DurableObjectBridge.ts:260).
 */
export const OnboardingTelemetry = Alchemy.Telemetry.layer(Layer.mergeAll(OnboardingEventTracer, OnboardingLogCauses));
