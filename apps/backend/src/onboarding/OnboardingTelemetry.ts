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
/**
 * The per-event tracer `Cloudflare.Telemetry()` registers (@alchemy.run/cloudflare src/Workers/Telemetry.ts:240). It is
 * internal at 2.0.0-beta.88 ("Not exported from the Cloudflare barrel", src/Workers/CloudflareTracer.ts:7) and loads
 * through the package's "./*" export. OnboardingTelemetry.test.ts fails on the tracer's outcomes if it changes.
 */
import { layer as cloudflareTracerLayer } from "@alchemy.run/cloudflare/Workers/CloudflareTracer";
import { Platform } from "@alchemy.run/domain/Platform";

const diagnosticReason = (reason: Cause.Reason<unknown>): Cause.Reason<unknown> =>
  Match.valueTags(reason, {
    Fail: () => Cause.makeFailReason("Failure"),
    Die: () => Cause.makeDieReason("Defect"),
    Interrupt: ({ fiberId }) => Cause.makeInterruptReason(fiberId),
  });

const diagnosticExit = (exit: Exit.Exit<unknown, unknown>): Exit.Exit<unknown, unknown> =>
  Exit.isSuccess(exit) ? Exit.void : Exit.failCause(Cause.fromReasons(Array.map(exit.cause.reasons, diagnosticReason)));

/**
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
const kindOf = (reason: Cause.Fail<unknown> | Cause.Die) => {
  const value = Predicate.isTagged(reason, "Fail") ? reason.error : reason.defect;

  return Function.pipe(
    Predicate.hasProperty(value, "_tag") && Predicate.isString(value._tag)
      ? decodeIdentifier(value._tag)
      : Option.none(),
    Option.orElse(() => (Predicate.isError(value) ? Option.map(decodeName(value), ({ name }) => name) : Option.none())),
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
const errorHeadersOf = (error: Error): ReadonlyArray<string> =>
  error.name.length > 0 && error.message.length > 0
    ? [`${error.name}: ${error.message}`]
    : error.name.length > 0
      ? [error.name, `${error.name}: `]
      : [error.message];

/**
 * Extracts V8 stack frames from a native Error by cutting its exact `${name}: ${message}` header by length rather than
 * splitting on line breaks, so a multi-line message (even one embedding fake `at` lines) can never pass the cut.
 * Rejects the entire stack if `stack` is not a V8 accessor property, does not begin with `${header}\n`, or contains any
 * line outside the strict V8 frame grammar.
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

  const matched = Array.findFirst(
    errorHeadersOf(error),
    (header) => stack === header || String.startsWith(`${header}\n`)(stack),
  );

  if (Option.isNone(matched) || stack === matched.value) {
    return [];
  }

  const lines = String.split(String.slice(matched.value.length + 1)(stack), "\n");

  if (!Array.every(lines, isSafeV8Frame)) {
    return [];
  }

  return Array.take(lines, MAX_STACK_FRAMES);
};

const locationInFrame = (raw: string): Option.Option<string> => {
  const parens = /\(([^()]+)\)/u.exec(raw);
  const candidate = parens?.[1] ?? String.replace(/^at /u, "")(raw);

  return isSafeLocation(candidate) ? Option.some(candidate) : Option.none();
};

const traceFrames = (reason: Cause.Fail<unknown> | Cause.Die): ReadonlyArray<string> => {
  const root = Context.getOption(Cause.reasonAnnotations(reason), Cause.StackTrace);

  if (Option.isNone(root)) {
    return [];
  }

  const frames: globalThis.Array<string> = [];
  let current: Cause.StackTrace["Service"] | undefined = root.value;

  while (current !== undefined && frames.length < MAX_STACK_FRAMES) {
    const name = current.name;

    if (isSafeSpanName(name)) {
      const raw = current.stack();
      const location = Predicate.isString(raw) ? locationInFrame(raw) : Option.none();

      frames.push(
        Option.match(location, {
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
  if (String.endsWith("Aggregate")(route)) {
    return "aggregate";
  }

  if (/View(?:V\d+)?$/u.test(route)) {
    return "view";
  }

  if (String.endsWith("Policy")(route)) {
    return "policy";
  }

  if (/Projection(?:V\d+)?$/u.test(route)) {
    return "projection";
  }

  if (String.endsWith("Stream")(route)) {
    return "stream";
  }

  if (String.endsWith(".DomainDirectory")(route)) {
    return "directory";
  }

  if (String.endsWith("Run")(route)) {
    return "backfill";
  }

  return "object";
};

/**
 * Extracts only the static Domain route prefix (`<Model>.<BlockClass>`) before the first `/` of a Durable Object's
 * name, never the key after `/`, and returns None for unrouted objects (whose name may be a user id).
 */
const domainBlockOf = (
  context: Context.Context<never>,
): Option.Option<{ readonly block: string; readonly route: string }> =>
  Option.flatMap(Context.getOption(context, Cloudflare.Workers.DurableObjectState), ({ id }) => {
    const name = id.name;

    if (!Predicate.isString(name)) {
      return Option.none();
    }

    return Option.flatMap(String.indexOf("/")(name), (slash) => {
      const route = String.slice(0, slash)(name);

      return isDomainRoute(route) ? Option.some({ block: classifyDomainRoute(route), route }) : Option.none();
    });
  });

const formatRedactedReason = (
  reason: Cause.Fail<unknown> | Cause.Die,
  label: "failure" | "defect",
  blockContext: Option.Option<{ readonly block: string; readonly route: string }>,
): string => {
  const value = Predicate.isTagged(reason, "Fail") ? reason.error : reason.defect;

  const suffix = Option.match(blockContext, {
    onNone: () => `(${label}, value redacted)`,
    onSome: ({ block, route }) => `(${label}, value redacted, in ${block} ${route})`,
  });

  const stackFrames = Predicate.isError(value) ? errorFrames(value) : [];
  const frames = Array.take([...stackFrames, ...traceFrames(reason)], MAX_STACK_FRAMES);
  const summary = `${kindOf(reason)} ${suffix}`;

  return Array.isReadonlyArrayEmpty(frames) ? summary : `${summary}\n${Array.join(frames, "\n")}`;
};

const redactedReason =
  (blockContext: Option.Option<{ readonly block: string; readonly route: string }>) =>
  (reason: Cause.Reason<unknown>): Cause.Reason<unknown> =>
    Match.valueTags(reason, {
      Fail: (fail) => Cause.makeFailReason(formatRedactedReason(fail, "failure", blockContext)),
      Die: (die) => Cause.makeDieReason(formatRedactedReason(die, "defect", blockContext)),
      Interrupt: ({ fiberId }) => Cause.makeInterruptReason(fiberId),
    });

/**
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

            const blockContext = Predicate.hasProperty(annotations, "domain.block")
              ? Option.none()
              : domainBlockOf(options.fiber.context);

            return {
              ...options,
              cause: Cause.fromReasons(Array.map(options.cause.reasons, redactedReason(blockContext))),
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
  (block: DomainBlockKind, name: string, operation: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.tapCause(effect, (cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.void
        : Effect.logError("Domain object call failed", cause).pipe(
            Effect.annotateLogs({
              "domain.block": block,
              "domain.name": name,
              "domain.operation": operation,
            }),
          ),
    );

/**
 * Logs each Domain block call's cause inside its Durable Object before Alchemy's `reportDefects`
 * (`alchemy/src/Workers/ObjectHost.ts:165-170`) stringifies it across the RPC boundary. Alarm-driven operations
 * (`kit.deliver`, policy `kit.run`, projection `kit.run`) already log their raw cause inside the object through
 * `AlarmCallback.ts:568` and are not logged twice. Runs under {@link OnboardingLogCauses} and
 * {@link OnboardingEventTracer}, so only the inner tag or class, static block annotations and validated stack frames
 * reach logs and no cause reaches span events.
 */
export const LogDomainObjectFailures = Layer.effect(
  Platform,
  Effect.map(Platform, (platform) =>
    Platform.of({
      ...platform,
      model: (model) =>
        Effect.map(platform.model(model), (host) => {
          const decisionHost = host.decision;

          const base = {
            ...host,
            aggregate: (aggregate: Parameters<typeof host.aggregate>[0], kit: Parameters<typeof host.aggregate>[1]) =>
              host.aggregate(aggregate, {
                ...kit,
                handle: (input) => logObjectFailure("aggregate", kit.name, "handle")(kit.handle(input)),
                seed: (input) => logObjectFailure("aggregate", kit.name, "seed")(kit.seed(input)),
                record: (input) => logObjectFailure("aggregate", kit.name, "record")(kit.record(input)),
                replay: (input) => logObjectFailure("aggregate", kit.name, "replay")(kit.replay(input)),
                consumersOf: (id, rows) =>
                  logObjectFailure("aggregate", kit.name, "consumersOf")(kit.consumersOf(id, rows)),
                rewrite: (run) => logObjectFailure("aggregate", kit.name, "rewrite")(kit.rewrite(run)),
                revise: (id, root, changes) =>
                  logObjectFailure("aggregate", kit.name, "revise")(kit.revise(id, root, changes)),
                reached: (id, events) => logObjectFailure("aggregate", kit.name, "reached")(kit.reached(id, events)),
                rollup: (input) => logObjectFailure("aggregate", kit.name, "rollup")(kit.rollup(input)),
                compactions: Array.map(kit.compactions, (compaction) => ({
                  ...compaction,
                  archive: (id, events) =>
                    logObjectFailure("aggregate", kit.name, "compaction")(compaction.archive(id, events)),
                })),
              }),
            view: (view: Parameters<typeof host.view>[0], kit: Parameters<typeof host.view>[1]) =>
              host.view(view, {
                ...kit,
                apply: (key, snapshot, deliveries) =>
                  logObjectFailure("view", kit.name, "apply")(kit.apply(key, snapshot, deliveries)),
                refold: (key, cursor, rows) =>
                  logObjectFailure("view", kit.name, "refold")(kit.refold(key, cursor, rows)),
                recall: (key, revised, rows) =>
                  logObjectFailure("view", kit.name, "recall")(kit.recall(key, revised, rows)),
                revise: (key, root, changes) =>
                  logObjectFailure("view", kit.name, "revise")(kit.revise(key, root, changes)),
                history: (target, source, id, rows) =>
                  logObjectFailure("view", kit.name, "history")(kit.history(target, source, id, rows)),
                replay: (input) => logObjectFailure("view", kit.name, "replay")(kit.replay(input)),
                consumersOf: (id, rows) => logObjectFailure("view", kit.name, "consumersOf")(kit.consumersOf(id, rows)),
                push: (key, subscription, snapshot, entries) =>
                  logObjectFailure("view", kit.name, "push")(kit.push(key, subscription, snapshot, entries)),
              }),
            stream: (stream: Parameters<typeof host.stream>[0], kit: Parameters<typeof host.stream>[1]) =>
              host.stream(stream, {
                ...kit,
                push: (key, subscription, meta, entries, latest) =>
                  logObjectFailure("stream", kit.name, "push")(kit.push(key, subscription, meta, entries, latest)),
              }),
          };

          if (decisionHost === undefined) {
            return base;
          }

          return {
            ...base,
            decision: (decision, kit) =>
              decisionHost(decision, {
                ...kit,
                reads: (command) => logObjectFailure("decision", kit.name, "reads")(kit.reads(command)),
                decide: (input) => logObjectFailure("decision", kit.name, "decide")(kit.decide(input)),
              }),
          };
        }),
    }),
  ),
);

/**
 * Alchemy's Worker and Durable Object bridges build this per event (alchemy src/Workers/WorkerBridge.ts:90,
 * src/Workers/DurableObjectBridge.ts:260).
 */
export const OnboardingTelemetry = Alchemy.Telemetry.layer(Layer.mergeAll(OnboardingEventTracer, OnboardingLogCauses));
