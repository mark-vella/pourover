import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as Tracer from "effect/Tracer";

/**
 * The per-event tracer `Cloudflare.Telemetry()` registers (@alchemy.run/cloudflare src/Workers/Telemetry.ts:240). It is
 * internal at 2.0.0-beta.87 ("Not exported from the Cloudflare barrel", src/Workers/CloudflareTracer.ts:7) and loads
 * through the package's "./*" export. OnboardingTelemetry.test.ts fails on the tracer's outcomes if it changes.
 */
import { layer as cloudflareTracerLayer } from "@alchemy.run/cloudflare/Workers/CloudflareTracer";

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

const redactedReason = (reason: Cause.Reason<unknown>): Cause.Reason<unknown> =>
  Match.valueTags(reason, {
    Fail: (fail) => Cause.makeFailReason(`${kindOf(fail)} (failure, value redacted)`),
    Die: (die) => Cause.makeDieReason(`${kindOf(die)} (defect, value redacted)`),
    Interrupt: ({ fiberId }) => Cause.makeInterruptReason(fiberId),
  });

/**
 * Domain logs a request's undeclared failure with its whole cause (@alchemy.run/domain src/internal.ts:38-54), and
 * Alchemy logs a failed alarm callback, durable callback or HTTP handler the same way
 * (alchemy src/Workers/Workerd/AlarmCallback.ts:568, src/Workers/StorageCallbacks.ts:160, src/HttpEffect.ts:81). A
 * defect's message can quote a decoded profile, so every logger of the event gets each reason's tag or class in place of
 * its value. The message, level and annotations, `domain.rpc` among them, stay.
 */
export const OnboardingLogCauses = Layer.effect(
  Logger.CurrentLoggers,
  Effect.map(Effect.service(Logger.CurrentLoggers), (loggers) => {
    const redacting = Logger.make<unknown, void>((options) => {
      const redacted = Array.isReadonlyArrayEmpty(options.cause.reasons)
        ? options
        : { ...options, cause: Cause.fromReasons(Array.map(options.cause.reasons, redactedReason)) };

      for (const logger of loggers) {
        logger.log(redacted);
      }
    });

    return new Set([redacting]);
  }),
);

/**
 * Alchemy's Worker and Durable Object bridges build this per event (alchemy src/Workers/WorkerBridge.ts:90,
 * src/Workers/DurableObjectBridge.ts:260).
 */
export const OnboardingTelemetry = Alchemy.Telemetry.layer(Layer.mergeAll(OnboardingEventTracer, OnboardingLogCauses));
