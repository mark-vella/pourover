import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as Tracer from "effect/Tracer";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { type AggregateKit, type HandleInput, Platform } from "@alchemy.run/domain/Platform";

import { ActorLookup } from "@pourover/backend/auth/ActorLookup";
import { AccountCaseAlertLive } from "@pourover/backend/onboarding/AccountCaseAlert";
import { HostedCaseReapply, HostedCaseStore } from "@pourover/backend/onboarding/CaseStore";
import { CaseTimings } from "@pourover/backend/onboarding/CaseTimings";
import { composeOnboarding } from "@pourover/backend/onboarding/composeOnboarding";
import { AuthUserDirectory } from "@pourover/backend/onboarding/maintenance/AuthUserDirectory";
import {
  clientMaintenanceReceiver,
  isMaintenancePath,
} from "@pourover/backend/onboarding/maintenance/clientMaintenanceReceiver";
import {
  MaintenanceAdmission,
  MaintenanceCredentialId,
} from "@pourover/backend/onboarding/maintenance/MaintenanceAdmission";
import { AccountNotWritable, AccountStatus } from "@pourover/onboarding/AccountStatus.external";
import { accountCaseTimings } from "@pourover/onboarding/Client/AccountCase";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";

/** Canary secrets and PII strings checked for leaks across spans, logs, and defect responses. */
export const canaries = {
  key: "r1t1KEYCANARYk7Qw9Zp2Lx4Vb6Nm8Rt0Ys3Uc5Ae1Gh7Jd9Fq",
  cookie: "r1t1COOKIECANARYc8Hv",
  profile: "R1T1 PROFILE CANARY p4Wz",
  error: "r1t1ERRORCANARYe5Tq",
} as const;

/** Target user IDs armed to throw a synthetic data-bearing defect inside the aggregate Durable Object. */
export const defectTargets = ["u-do-defect-owner", "u-do-defect-natural"] as const;

/** Recorded summary of one completed span inspected by the local telemetry probe tests. */
export interface SpanSummary {
  readonly event: number;
  readonly name: string;
  readonly ctor: string;
  readonly runInContext: boolean;
  readonly ends: number;
  readonly nativeEndUnchanged: boolean;
  readonly exit: string;
  readonly exitHits: ReadonlyArray<string>;
  readonly spanHits: ReadonlyArray<string>;
}

// workerd runs the Worker and its Durable Objects in one isolate locally (see redelivery/worker.ts), so
// these see the spans and logs of both.
const summaries: globalThis.Array<SpanSummary> = [];

const logs: globalThis.Array<string> = [];

const logHits: globalThis.Array<string> = [];

const logCauses: globalThis.Array<string> = [];

const defects: globalThis.Array<{
  readonly target: string;
  readonly inDurableObject: boolean;
  readonly objectName: string | null;
}> = [];

const armed = new Set<string>(defectTargets);

let events = 0;

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- walks every raw value a span or log record retains, which no schema describes.
const hitsIn = (root: unknown, rootPath: string) => {
  const hits: globalThis.Array<string> = [];
  const seen = new Set<unknown>();

  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- the same raw walk, one value at a time.
  const visit = (value: unknown, path: string): void => {
    if (Predicate.isString(value)) {
      for (const [name, canary] of Record.toEntries(canaries)) {
        if (Function.pipe(value, String.includes(canary))) {
          hits.push(`${name}@${path}`);
        }
      }

      return;
    }

    if (!Predicate.isObjectOrArray(value) || seen.has(value)) {
      return;
    }

    seen.add(value);

    if (Predicate.isMap(value)) {
      for (const [key, entry] of value) {
        visit(key, `${path}.<key>`);
        visit(entry, `${path}.<${globalThis.String(key)}>`);
      }
    }

    if (Predicate.isSet(value)) {
      for (const entry of value) {
        visit(entry, `${path}.<entry>`);
      }
    }

    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Reflect.getOwnPropertyDescriptor(value, key);

      if (descriptor !== undefined && "value" in descriptor) {
        visit(descriptor.value, `${path}.${globalThis.String(key)}`);
      }
    }
  };

  visit(root, rootPath);

  return hits;
};

const nativeSpan: { readonly end: Tracer.Span["end"] } = Tracer.NativeSpan.prototype;

const nativeSpanEnd = nativeSpan.end;

const countingCompletions = (span: Tracer.Span) => {
  let status = span.status;
  let completions = 0;

  Object.defineProperty(span, "status", {
    get: () => status,
    set: (next: Tracer.SpanStatus) => {
      completions += Predicate.isTagged(next, "Ended") ? 1 : 0;
      status = next;
    },
  });

  return () => completions;
};

const exitOutcome = (exit: Exit.Exit<unknown, unknown>) => {
  if (!Exit.isSuccess(exit)) {
    return "failure";
  }

  return exit.value === undefined ? "void" : "value";
};

const summarize = (span: Tracer.Span, event: number, ends: number): SpanSummary => {
  const maybeExit = Predicate.isTagged(span.status, "Ended") ? Option.some(span.status.exit) : Option.none();

  return {
    event,
    name: span.name,
    ctor: span.constructor.name,
    // The event tracer's span holds its invocation's async context (`asyncContext.run` since beta.86,
    // `@alchemy.run/cloudflare/src/Workers/CloudflareTracer.ts:23-35`).
    runInContext:
      Predicate.hasProperty(span, "asyncContext") &&
      Predicate.hasProperty(span.asyncContext, "run") &&
      Predicate.isFunction(span.asyncContext.run),
    ends,
    nativeEndUnchanged: nativeSpan.end === nativeSpanEnd,
    exit: Option.match(maybeExit, { onNone: () => "open", onSome: exitOutcome }),
    exitHits: Option.match(maybeExit, { onNone: () => [], onSome: (ended) => hitsIn(ended, "exit") }),
    spanHits: [...hitsIn(span, "span"), ...hitsIn(span.status, "span.status")],
  };
};

const capturing = (tracer: Layer.Layer<never>) =>
  Layer.effect(
    Tracer.Tracer,
    Effect.map(Tracer.Tracer, (event) => {
      const id = events++;

      return Tracer.make({
        span: (options) => {
          const span = event.span(options);
          const end = span.end.bind(span);
          const completions = countingCompletions(span);

          span.end = (endTime, exit) => {
            end(endTime, exit);
            summaries.push(summarize(span, id, completions()));
          };

          return span;
        },
        context: event.context,
      });
    }),
  ).pipe(Layer.provide(tracer));

const capturingLogger = Logger.make((options) => {
  const record = {
    message: options.message,
    cause: options.cause,
    annotations: options.fiber.getRef(References.CurrentLogAnnotations),
  };

  logHits.push(...hitsIn(record, `log${logs.length}`));

  if (options.cause.reasons.length > 0) {
    const reasons = Array.map(options.cause.reasons, (reason) =>
      Match.valueTags(reason, {
        Fail: (fail) => `Fail ${Predicate.isString(fail.error) ? fail.error : "<value>"}`,
        Die: (die) => `Die ${Predicate.isString(die.defect) ? die.defect : "<value>"}`,
        Interrupt: () => "Interrupt",
      }),
    );

    logCauses.push(
      `${Function.pipe(Array.ensure(options.message), Array.map(globalThis.String), Array.join(" "))}: ${Array.join(reasons, ", ")}`,
    );
  }

  logs.push(
    `${options.logLevel} ${Function.pipe(Array.ensure(options.message), Array.map(globalThis.String), Array.join(" "))}`,
  );
});

const isMaintenanceCommand = Schema.is(Schema.TaggedStruct("ResolveAccountResolution", {}));

const defecting = Effect.fn("r1t1.do-defect")(function* (kit: AggregateKit, input: HandleInput) {
  armed.delete(input.id);
  const decided = yield* kit.handle(input);
  const maybeState = yield* Effect.serviceOption(Cloudflare.Workers.DurableObjectState);

  defects.push({
    target: input.id,
    inDurableObject: Option.isSome(maybeState),
    objectName: Option.match(maybeState, { onNone: () => null, onSome: (state) => state.id.name ?? null }),
  });

  yield* Effect.logInfo("r1t1 DO fault armed");

  return yield* Effect.die({ kind: "r1t1-synthetic-defect", detail: canaries.error, decided });
});

const DefectingDecide = Layer.effect(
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
              handle: (input) =>
                armed.has(input.id) && isMaintenanceCommand(input.command) ? defecting(kit, input) : kit.handle(input),
            }),
        })),
    }),
  ),
);

const UnwritableAccountStatus = AccountStatus.toLayer(
  Effect.succeed({
    deleteAuthUser: () => Effect.die("this fixture deletes no account"),
    markOnboarded: () => AccountNotWritable.make({ reason: "missing-user" }),
  }),
);

// Unlike the shared `CookieActorLookup`, which reads a header that starts with `session=`, this finds `session=`
// anywhere among several cookies.
const MultiCookieActorLookup = Layer.succeed(ActorLookup, {
  getActor: (input) =>
    Effect.succeed(
      Option.match(Option.fromNullishOr(/(?:^|;\s*)session=([^;]+)/u.exec(input.cookie)?.[1]), {
        onNone: () => null,
        onSome: (userId) => ({ userId, role: "client", status: "created" }) as const,
      }),
    ),
});

const SilentReminderMail = ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void }));

const credentialId = MaintenanceCredentialId.make("r1t1-probe");

const maybeCapability = Option.some({
  key: Redacted.make(canaries.key),
  credentialId,
  expiresAt: DateTime.makeUnsafe("2030-01-01T00:00:00.000Z"),
});

/**
 * Builds the Worker implementation for a local telemetry probe with the given tracer, console wrapper, and platform
 * decorator.
 */
export const probe = (input: {
  readonly tracer: Layer.Layer<never>;
  readonly wrapConsole: (capture: Layer.Layer<never>) => Layer.Layer<never>;
  readonly decoratePlatform: Layer.Layer<Platform, never, Platform>;
}) =>
  Effect.gen(function* () {
    const api = yield* ClientOnboardingApi;
    const receiver = yield* clientMaintenanceReceiver;

    const fetch = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;

      if (request.url === "/control") {
        yield* Effect.annotateCurrentSpan({ "r1t1.control": { displayName: canaries.profile } }).pipe(
          Effect.withSpan("r1t1.control"),
        );

        return HttpServerResponse.empty({ status: 204 });
      }

      if (request.url === "/spans") {
        return yield* HttpServerResponse.json({ summaries, logs, logHits, logCauses, defects });
      }

      if (isMaintenancePath(request.url)) {
        return yield* receiver.fetch;
      }

      return yield* api.fetch;
    });

    return { fetch };
  }).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the fixture Worker is its own runtime entry point.
    Effect.provide(
      Layer.mergeAll(
        HostedCaseReapply.pipe(
          Layer.provide(CaseTimings.layer),
          Layer.provideMerge(composeOnboarding("record", accountCaseTimings)),
          Layer.provide(
            Layer.mergeAll(
              MultiCookieActorLookup,
              UnwritableAccountStatus,
              SilentReminderMail,
              ReminderOffsets.layer,
              HostedCaseStore,
              AccountCaseAlertLive,
            ),
          ),
        ),
        MaintenanceAdmission.layer(maybeCapability, "record"),
        Layer.succeed(
          AuthUserDirectory,
          AuthUserDirectory.of({ describe: () => Effect.die("this fixture describes no auth user") }),
        ),
        CaseTimings.layer,
        Alchemy.Telemetry.layer(
          Layer.mergeAll(
            capturing(input.tracer),
            input.wrapConsole(Logger.layer([capturingLogger], { mergeWithExisting: true })),
          ),
        ),
      ).pipe(
        Layer.provide(DefectingDecide),
        Layer.provide(input.decoratePlatform),
        Layer.provide(DomainCloudflare.layerDurableObjects()),
      ),
    ),
  );
