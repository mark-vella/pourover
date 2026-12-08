import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Record from "effect/Record";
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
 * into an event of the current span (effect src/internal/effect.ts:7121-7139), so every event drops the cause. The log
 * line keeps it.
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

/**
 * Alchemy's Worker and Durable Object bridges build this per event (alchemy src/Workers/WorkerBridge.ts:90,
 * src/Workers/DurableObjectBridge.ts:224).
 */
export const OnboardingTelemetry = Alchemy.Telemetry.layer(OnboardingEventTracer);
