import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Logger from "effect/Logger";
import * as Match from "effect/Match";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Tracer from "effect/Tracer";

import { assert, describe, expect, it } from "@effect/vitest";

import type { Progress } from "@pourover/onboarding/Progress";
import { OnboardingUnavailable } from "@pourover/www-app/service/Onboarding";

import * as Journey from "../../auth-restricted-serving/Journey.ts";
import * as Scenario from "../../Scenario.ts";
import * as ScriptedPg from "../auth-hyperdrive-rotation/ScriptedPg.ts";
import * as Retains from "../retains.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const encodeJsonWithBigInts = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Unknown, {
    replacer: (_key, value) => (Predicate.isBigInt(value) ? globalThis.String(value) : value),
  }),
);

const tokenCanary = "serving-token-canary-3b1f";

const cookieCanary = "serving-cookie-canary-a7d2";

const capabilityCanary = "serving-capability-canary-5e90";

const transportCanary = "serving-transport-canary-c4e1";

const neighborCanary = "serving-neighbor-canary-7a1c";

const privateCanaries = [tokenCanary, cookieCanary, capabilityCanary, transportCanary, Scenario.password];

const appOrigin = "https://app.example";

const target = {
  appUrl: `${appOrigin}/`,
  probeUrl: "https://probe.example",
  capability: Redacted.make(capabilityCanary),
};

const sessionHeader = `${Scenario.sessionCookie}=${cookieCanary}`;

const user = { id: "user-ada", email: "g2serve-password-offline@example.com", role: "client", emailVerified: false };

type Mode = "complete" | "malformed link" | "submit refused" | "me transport failure" | "sign-up rejected";

type Headers = Readonly<globalThis.Record<string, string>>;

type ObservedTelemetry = {
  readonly exit: Exit.Exit<unknown, unknown>;
  readonly neighbor: number;
  readonly serialized: string;
  readonly telemetry: { readonly spans: unknown; readonly logs: ReadonlyArray<unknown> };
};

const foreignError = () => {
  const error = new Error("socket closed");

  Reflect.defineProperty(error, "detail", { value: transportCanary, enumerable: false });

  return error;
};

const observe = Effect.fnUntraced(function* <A, E>(
  journey: (openOnboarding: Journey.OpenOnboarding) => Effect.Effect<A, E, HttpClient.HttpClient>,
  mode: Mode = "complete",
) {
  const { spans, tracer } = ScriptedPg.recordingTracer();
  const logs: globalThis.Array<unknown> = [];
  const logger = Logger.make((options) => logs.push(options.message));
  const opened: globalThis.Array<string> = [];
  let onboarded = false;
  let signedOut = false;
  let submits = 0;

  const progress = yield* SubscriptionRef.make<Progress>({ state: "not-started", next: ["profile"] });

  const moveTo = (next: Progress) => SubscriptionRef.set(progress, next).pipe(Effect.as(next));

  const onboarding: Scenario.AppOnboarding = {
    start: () => moveTo({ state: "in-progress", next: ["profile"] }),
    saveProfile: () => moveTo({ state: "in-progress", next: ["profile", "terms"] }),
    acceptTerms: () => moveTo({ state: "in-progress", next: ["profile", "submit"] }),
    submit: Effect.fnUntraced(function* () {
      submits += 1;

      if (mode === "submit refused") {
        return yield* OnboardingUnavailable.make({});
      }

      const finishing = yield* moveTo({ state: "finishing", next: ["submit"] });

      yield* Effect.sync(() => (onboarded = true)).pipe(
        Effect.andThen(moveTo({ state: "completed", next: [] })),
        Effect.forkDetach,
      );

      return finishing;
    }),
    stopReminders: () => SubscriptionRef.get(progress),
    deleteAccount: () => Effect.die("this journey deletes no account"),
    watch: () => SubscriptionRef.changes(progress),
  };

  const openOnboarding: Journey.OpenOnboarding = () => Effect.succeed(onboarding);

  const client = HttpClient.make((request, url) => {
    const respond = (body: string, status = 200, headers: Headers = {}) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status, headers })));

    // The fake encodes only answers it writes itself, so a failed encode is a defect of the fake.
    const respondJson = (body: Schema.Json, status = 200, headers: Headers = {}) =>
      encodeJson(body).pipe(
        Effect.orDie,
        Effect.flatMap((text) => respond(text, status, headers)),
      );

    const signedIn = Function.pipe(request.headers["cookie"] ?? "", String.includes(sessionHeader)) && !signedOut;
    const setSession = { "set-cookie": `${sessionHeader}; Path=/; Secure; HttpOnly` };

    if (url.host === "probe.example" && url.pathname === "/mail/link") {
      const kind = Function.pipe(url.searchParams.get("email") ?? "", String.includes("magic"))
        ? "magic-link"
        : "verification";

      const path = kind === "magic-link" ? "/api/auth/magic-link/verify" : "/api/auth/verify-email";

      const recorded =
        mode === "malformed link"
          ? `http://[?token=${tokenCanary}`
          : `${appOrigin}${path}?token=${tokenCanary}&callbackURL=%2Fonboarding`;

      return respondJson({ kind, url: recorded });
    }

    if (url.host === "ordinary.example") {
      return respond("{}");
    }

    return Match.value(url.pathname).pipe(
      Match.when("/api/auth/sign-up/email", () =>
        mode === "sign-up rejected"
          ? respondJson(
              {
                code: `${tokenCanary}_${cookieCanary}`,
                message: `Rejected ${Scenario.password} with ${capabilityCanary}`,
              },
              400,
            )
          : respondJson({ token: null, user }),
      ),
      Match.when("/api/auth/sign-in/magic-link", () => respond('{"status":true}')),
      Match.whenOr("/api/auth/verify-email", "/api/auth/magic-link/verify", () => {
        opened.push(url.pathname);

        return respond("", 302, {
          ...setSession,
          location: `${url.pathname === "/api/auth/magic-link/verify" ? appOrigin : ""}/onboarding?token=${tokenCanary}`,
        });
      }),
      Match.when("/api/auth/sign-in/email", () => respondJson({ token: cookieCanary, user }, 200, setSession)),
      Match.when("/api/auth/get-session", () =>
        respondJson(signedIn ? { session: { token: cookieCanary }, user: { id: user.id, email: user.email } } : null),
      ),
      Match.when("/api/me", () => {
        if (mode === "me transport failure" && onboarded) {
          return Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request, cause: foreignError() }),
            }),
          );
        }

        if (!signedIn) {
          return respond('{"_tag":"Unauthorized"}', 401);
        }

        return respondJson({ userId: user.id, role: "client", status: onboarded ? "onboarded" : "created" });
      }),
      Match.when("/api/auth/sign-out", () => {
        signedOut = true;

        return respond('{"success":true}');
      }),
      Match.orElse(() => respond("{}", 404)),
    );
  });

  const result = yield* Effect.gen(function* () {
    const exit = yield* journey(openOnboarding).pipe(Effect.withSpan("serving.gate"), Effect.exit);
    const neighbor = yield* client.get(`https://ordinary.example/health?marker=${neighborCanary}`);

    return { exit, neighbor: neighbor.status };
  }).pipe(
    Effect.provideService(HttpClient.HttpClient, client),
    Effect.provideService(HttpClient.TracerHeaderFilter, () => true),
    Effect.provideService(Tracer.Tracer, tracer),
    Effect.provideService(References.CurrentLoggers, new Set([logger])),
  );

  const telemetry = {
    failure: Exit.isFailure(result.exit) ? result.exit : null,
    spans: Array.map(spans, (span) => ({
      name: span.name,
      attributes: Record.fromEntries(span.attributes),
      status: span.status,
    })),
    logs,
  };

  const serialized = yield* encodeJsonWithBigInts(telemetry);

  return { ...result, spans, telemetry, serialized, opened, submits };
});

const passwordClient = (openOnboarding: Journey.OpenOnboarding) =>
  Journey.passwordJourney(target, "offline", openOnboarding);

const magicClient = () => Journey.magicLinkJourney(target, "offline");

const expectNothingPrivateRetained = (observed: ObservedTelemetry) => {
  for (const canary of privateCanaries) {
    expect(observed.serialized).not.toContain(canary);
    expect(Retains.retains(observed.exit, canary)).toBe(false);
    expect(Retains.retains(observed.telemetry.spans, canary)).toBe(false);
    expect(Retains.retains(observed.telemetry.logs, canary)).toBe(false);
  }

  expect(observed.neighbor).toBe(200);
  expect(Retains.retains(observed.telemetry.spans, neighborCanary)).toBe(true);
};

describe("restricted serving journeys keep private client data out of what they retain", () => {
  it.effect("the heap walk finds a canary held only in a non-enumerable field of a foreign error", () =>
    Effect.gen(function* () {
      const serialized = yield* encodeJson(foreignError());

      expect(Retains.retains(foreignError(), transportCanary)).toBe(true);
      expect(serialized).not.toContain(transportCanary);
      expect(Retains.retains({ kept: Redacted.make(transportCanary) }, transportCanary)).toBe(false);
    }),
  );

  it.live("a password client completes onboarding once, and the journey returns only safe observations", () =>
    Effect.gen(function* () {
      const observed = yield* observe(passwordClient);

      assert(Exit.isSuccess(observed.exit));
      const outcome = observed.exit.value;

      expect(outcome.signedUp).toStrictEqual({
        status: 200,
        setCookies: [],
        sessionTokenIssued: false,
        email: user.email,
        role: "client",
        emailVerified: false,
        userId: user.id,
      });
      expect(outcome.link).toStrictEqual({
        kind: "verification",
        origin: appOrigin,
        pathname: "/api/auth/verify-email",
        callbackURL: "/onboarding",
      });
      expect(outcome.verified).toStrictEqual({ status: 302, location: "/onboarding?token", sessionCookieSet: true });
      expect(outcome.signedIn).toStrictEqual({ status: 200, sessionCookieSet: true });
      expect(outcome.session).toStrictEqual({ status: 200, user: { id: user.id, email: user.email } });
      expect(outcome.created).toStrictEqual({
        status: 200,
        body: { userId: user.id, role: "client", status: "created" },
      });
      expect(outcome.replies.at(-1)).toStrictEqual(["finishing", ["submit"]]);
      expect(outcome.transitions.at(-1)).toStrictEqual(["completed", []]);
      expect(outcome.stored).toStrictEqual(["completed", []]);
      expect(outcome.completed).toStrictEqual({
        status: 200,
        body: { userId: user.id, role: "client", status: "onboarded" },
      });
      expect(outcome.signedOut).toStrictEqual({ status: 200, body: { success: true } });
      expect(outcome.replayed).toStrictEqual(Scenario.unauthorized);
      expect(observed.submits).toBe(1);
      expect(ScriptedPg.spansNamed(observed.spans, "Serving.passwordJourney")).toStrictEqual([
        { attributes: {}, ended: "succeeded" },
      ]);

      expectNothingPrivateRetained(observed);
    }),
  );

  it.live("a magic-link client signs in, and the journey returns only safe observations", () =>
    Effect.gen(function* () {
      const observed = yield* observe(magicClient);

      assert(Exit.isSuccess(observed.exit));
      expect(observed.exit.value.link.pathname).toBe("/api/auth/magic-link/verify");
      expect(observed.exit.value.verified).toStrictEqual({
        status: 302,
        location: "https://app.example/onboarding?token",
        sessionCookieSet: true,
      });

      expectNothingPrivateRetained(observed);
    }),
  );

  it.live("a token-bearing malformed link fails safely before any request opens it", () =>
    Effect.gen(function* () {
      const observed = yield* observe(passwordClient, "malformed link");

      assert(Exit.isFailure(observed.exit));
      expect(Cause.squash(observed.exit.cause)).toStrictEqual(
        Journey.ServingResponseInvalid.make({ operation: "link" }),
      );
      expect(observed.opened).toStrictEqual([]);
      expect(ScriptedPg.spansNamed(observed.spans, "Serving.passwordJourney")).toStrictEqual([
        { attributes: {}, ended: { failed: Journey.ServingResponseInvalid.make({ operation: "link" }) } },
      ]);

      expectNothingPrivateRetained(observed);
    }),
  );

  it.live(
    "a rejected sign-up fails with its step and status only, keeping none of the response's code or message",
    () =>
      Effect.gen(function* () {
        const observed = yield* observe(passwordClient, "sign-up rejected");

        const rejected = Scenario.ScenarioStepFailed.make({
          step: "sign up",
          status: 400,
          guidance:
            "Better Auth did not answer sign up with a new user. Search the auth Worker's logs for this request.",
        });

        assert(Exit.isFailure(observed.exit));
        expect(Cause.squash(observed.exit.cause)).toStrictEqual(rejected);
        expect(observed.opened).toStrictEqual([]);
        expect(ScriptedPg.spansNamed(observed.spans, "Serving.passwordJourney")).toStrictEqual([
          { attributes: {}, ended: { failed: rejected } },
        ]);
        expect(ScriptedPg.spansNamed(observed.spans, "serving.gate")).toStrictEqual([
          { attributes: {}, ended: { failed: rejected } },
        ]);

        expectNothingPrivateRetained(observed);
      }),
  );

  it.live("a refused Submit fails with its step and tag only, after the client held a session", () =>
    Effect.gen(function* () {
      const observed = yield* observe(passwordClient, "submit refused");

      assert(Exit.isFailure(observed.exit));
      expect(Cause.squash(observed.exit.cause)).toStrictEqual(
        Scenario.ScenarioStepFailed.make({
          step: "submit",
          status: null,
          guidance: "The www-app Onboarding service failed with OnboardingUnavailable.",
        }),
      );
      expect(observed.submits).toBe(1);

      expectNothingPrivateRetained(observed);
    }),
  );

  it.live("a transport failure whose foreign cause holds a canary keeps none of it", () =>
    Effect.gen(function* () {
      const observed = yield* observe(passwordClient, "me transport failure");

      assert(Exit.isFailure(observed.exit));
      const failure = Cause.squash(observed.exit.cause);

      expect(Predicate.isTagged(failure, "ScenarioStepFailed")).toBe(true);
      expect(failure).toMatchObject({ step: "GET /api/me after completing", status: null });

      expectNothingPrivateRetained(observed);
    }),
  );
});
