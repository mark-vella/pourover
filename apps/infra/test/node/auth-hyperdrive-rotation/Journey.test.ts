/* oxlint-disable effecttsgo/missed-pipeable-opportunity -- `assert(Exit.isFailure(exit))` and `assert(Exit.isSuccess(exit))`
   narrow the Exit for the `exit.cause` and `exit.value` reads after them, and the pipe form
   `exit.pipe(Exit.isFailure, assert)` drops that assertion signature. */
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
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
import * as Tracer from "effect/Tracer";

import { assert, describe, expect, it } from "@effect/vitest";

import {
  ActorResponseInvalid,
  JourneyResponseInvalid,
  actorAt,
  journeyAt,
} from "../../auth-hyperdrive-rotation/Journey.ts";
import { RunId } from "../../auth-hyperdrive-rotation/Probe.ts";
import { ProbeRequestFailed } from "../../auth-hyperdrive-rotation/ProbeRequest.ts";
import { sessionCookie } from "../../Scenario.ts";
import { retains } from "../retains.ts";
import { recordingTracer, spansNamed } from "./ScriptedPg.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const encodeJsonWithBigInts = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Unknown, {
    replacer: (_key, value) => (Predicate.isBigInt(value) ? String(value) : value),
  }),
);

const cookieCanary = "journey-cookie-canary-0dc4";

const capabilityCanary = "journey-capability-canary-65e2";

const linkCanary = "journey-link-canary-d9a3";

const transportCanary = "journey-transport-canary-59ac";

const cookieHeader = `${sessionCookie}=${cookieCanary}`;

const target = { probeUrl: "https://probe.example", capability: Redacted.make(capabilityCanary) };

const actor = { userId: "user-ada", role: "client", status: "onboarded" };

type Mode =
  | "complete"
  | "transport failure"
  | "malformed actor"
  | "malformed completion"
  | "malformed link"
  | "relative link"
  | "lookup failure"
  | "rpc failure"
  | "private failure"
  | "completed lookup failure"
  | "signed-out lookup failure";

const observe = Effect.fnUntraced(function* (signOut: boolean, mode: Mode = "complete") {
  const { spans, tracer } = recordingTracer();
  const logs: globalThis.Array<unknown> = [];
  const logger = Logger.make(({ message }) => logs.push(message));
  const sentCookies: globalThis.Array<string> = [];
  const verificationUrls: globalThis.Array<string> = [];
  let onboarded = false;
  let signedOut = false;

  const client = HttpClient.make((request, url) => {
    const response = (body: string, status = 200, headers = {}) =>
      Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status, headers })));

    // The fixture encodes bodies it writes itself, so a failed encode is a defect of the fixture.
    const json = (body: Schema.Json) =>
      encodeJson(body).pipe(
        Effect.orDie,
        Effect.flatMap((text) => response(text)),
      );

    if (url.pathname === "/api/auth/sign-in/magic-link") {
      return response('{"status":true}');
    }

    if (url.pathname === "/auth/link") {
      const recordedLink = Match.value(mode).pipe(
        Match.when("malformed link", () => `http://[?token=${linkCanary}`),
        Match.when("relative link", () => `/api/auth/magic-link/verify?token=${linkCanary}`),
        Match.orElse(() => `${target.probeUrl}/api/auth/magic-link/verify?token=${linkCanary}`),
      );

      return json({ kind: "magic-link", url: recordedLink });
    }

    if (url.pathname === "/api/auth/magic-link/verify") {
      verificationUrls.push(url.href);

      return response("", 302, {
        "set-cookie": `${cookieHeader}; Path=/; Secure; HttpOnly`,
        location: `/?token=${linkCanary}`,
      });
    }

    if (url.pathname === "/auth/actor") {
      const cookie = request.headers["cookie"] ?? "";
      sentCookies.push(cookie);

      if (
        mode === "lookup failure" ||
        (mode === "completed lookup failure" && onboarded) ||
        (mode === "signed-out lookup failure" && signedOut)
      ) {
        return json({ failure: "SessionLookupFailed", detail: cookieCanary });
      }

      if (mode === "rpc failure") {
        return json({ failure: "RpcClientError", detail: capabilityCanary });
      }

      if (mode === "private failure") {
        return json({ failure: cookieCanary, [linkCanary]: transportCanary });
      }

      if (mode === "malformed actor") {
        return json({ actor: { userId: "user-ada", role: cookieCanary, status: "created" } });
      }

      return json({
        actor: cookie === cookieHeader && !signedOut ? { ...actor, status: onboarded ? "onboarded" : "created" } : null,
      });
    }

    if (url.pathname === "/auth/complete") {
      if (mode === "transport failure") {
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, cause: new Error(transportCanary) }),
          }),
        );
      }

      if (mode === "malformed completion") {
        return json({ completed: cookieCanary });
      }

      onboarded = true;

      return response('{"completed":true}');
    }

    if (url.pathname === "/api/auth/sign-out") {
      signedOut = true;

      return response('{"success":true}');
    }

    return response("{}");
  });

  const result = yield* Effect.gen(function* () {
    const exit = yield* journeyAt(target, RunId.make("offline-run"), "owner", signOut).pipe(
      Effect.withSpan("rotation.authGate"),
      Effect.exit,
    );

    const resuming = Exit.isSuccess(exit) ? actorAt(target, exit.value.cookie, "kept-session") : Effect.succeed(null);
    const resumed = yield* resuming;
    const ordinary = yield* client.get("https://ordinary.example/health");

    return { exit, resumed, ordinary: ordinary.status };
  }).pipe(
    Effect.provideService(HttpClient.HttpClient, client),
    Effect.provideService(HttpClient.TracerHeaderFilter, () => true),
    Effect.provideService(Tracer.Tracer, tracer),
    Effect.provideService(References.CurrentLoggers, new Set([logger])),
  );

  const serialized = yield* encodeJsonWithBigInts({
    failure: Exit.isFailure(result.exit) ? result.exit : null,
    spans: Array.map(spans, ({ name, attributes, status }) => ({
      name,
      attributes: Record.fromEntries(attributes),
      status,
    })),
    logs,
  });

  return { ...result, spans, logs, serialized, sentCookies, verificationUrls };
});

describe("real auth journey retained telemetry", () => {
  for (const signOut of [false, true]) {
    it.effect(`retains a usable session without recording its secret, signOut=${String(signOut)}`, () =>
      Effect.gen(function* () {
        const result = yield* observe(signOut);
        assert(Exit.isSuccess(result.exit));
        expect(result.exit.value.completedActor).toEqual(actor);
        expect(result.exit.value.replayed).toEqual(signOut ? null : "not signed out");
        expect(result.resumed).toEqual({ actor: signOut ? null : actor });
        expect(result.sentCookies.at(-1)).toBe(cookieHeader);
        expect(result.ordinary).toBe(200);

        for (const canary of [cookieCanary, capabilityCanary, linkCanary, transportCanary]) {
          expect(result.serialized).not.toContain(canary);
        }

        expect(Redacted.isRedacted(result.exit.value.cookie)).toBe(true);
        expect(spansNamed(result.spans, "journey")).toEqual([{ attributes: {}, ended: "succeeded" }]);
        expect(Array.filter(result.spans, ({ name }) => name === "GET")).toHaveLength(1);
      }),
    );
  }

  it.effect("keeps failure telemetry safe after the browser already received a session", () =>
    Effect.gen(function* () {
      const result = yield* observe(false, "transport failure");
      assert(Exit.isFailure(result.exit));
      expect(Cause.squash(result.exit.cause)).toEqual(
        ProbeRequestFailed.make({ path: "/auth/complete", status: null, phase: "transport" }),
      );

      for (const canary of [cookieCanary, capabilityCanary, linkCanary, transportCanary]) {
        expect(result.serialized).not.toContain(canary);
      }

      expect(result.ordinary).toBe(200);
    }),
  );

  for (const [mode, operation] of [
    ["malformed actor", "actor"],
    ["malformed completion", "complete"],
  ] as const) {
    it.effect(`maps ${mode} without retaining the private body`, () =>
      Effect.gen(function* () {
        const result = yield* observe(false, mode);
        assert(Exit.isFailure(result.exit));
        expect(Cause.squash(result.exit.cause)).toEqual(
          operation === "actor"
            ? ActorResponseInvalid.make({ stage: "after-sign-in", status: 200, response: "unrecognized" })
            : JourneyResponseInvalid.make({ operation }),
        );

        for (const canary of [cookieCanary, capabilityCanary, linkCanary, transportCanary]) {
          expect(result.serialized).not.toContain(canary);
        }
      }),
    );
  }

  for (const [mode, stage, response] of [
    ["lookup failure", "after-sign-in", "SessionLookupFailed"],
    ["rpc failure", "after-sign-in", "RpcClientError"],
    ["private failure", "after-sign-in", "unrecognized"],
    ["completed lookup failure", "after-completion", "SessionLookupFailed"],
    ["signed-out lookup failure", "after-sign-out", "SessionLookupFailed"],
  ] as const) {
    it.effect(`identifies ${mode} at ${stage} without retaining private response fields`, () =>
      Effect.gen(function* () {
        const result = yield* observe(true, mode);
        assert(Exit.isFailure(result.exit));
        expect(Cause.squash(result.exit.cause)).toEqual(ActorResponseInvalid.make({ stage, status: 200, response }));
        expect(Array.every(result.exit.cause.reasons, Cause.isFailReason)).toBe(true);

        for (const canary of [cookieCanary, capabilityCanary, linkCanary, transportCanary]) {
          expect(retains({ exit: result.exit, spans: result.spans, logs: result.logs }, canary)).toBe(false);
        }

        expect(Array.filter(result.spans, ({ name }) => name === "GET")).toHaveLength(1);
        expect(result.ordinary).toBe(200);
      }),
    );
  }

  it.effect("identifies a failed kept-session read separately from a new journey", () =>
    Effect.gen(function* () {
      const client = HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response('{"failure":"SessionLookupFailed"}', { status: 200 })),
        ),
      );

      const exit = yield* actorAt(target, Redacted.make(cookieHeader), "kept-session").pipe(
        Effect.provideService(HttpClient.HttpClient, client),
        Effect.exit,
      );

      assert(Exit.isFailure(exit));
      expect(Cause.squash(exit.cause)).toEqual(
        ActorResponseInvalid.make({ stage: "kept-session", status: 200, response: "SessionLookupFailed" }),
      );
    }),
  );

  it.effect("maps a token-bearing invalid URL before request construction can leak it", () =>
    Effect.gen(function* () {
      const result = yield* observe(false, "malformed link");
      assert(Exit.isFailure(result.exit));

      for (const canary of [cookieCanary, capabilityCanary, linkCanary, transportCanary]) {
        expect(result.serialized).not.toContain(canary);
      }

      const expected = JourneyResponseInvalid.make({ operation: "link" });
      expect(Cause.squash(result.exit.cause)).toEqual(expected);
      expect(Array.every(result.exit.cause.reasons, Cause.isFailReason)).toBe(true);
      expect(result.verificationUrls).toEqual([]);

      for (const name of ["journey", "rotation.authGate"]) {
        expect(spansNamed(result.spans, name)).toEqual([{ attributes: {}, ended: { failed: expected } }]);
      }

      expect(result.ordinary).toBe(200);
    }),
  );

  it.effect("preserves valid relative links and their session behavior", () =>
    Effect.gen(function* () {
      const result = yield* observe(false, "relative link");
      assert(Exit.isSuccess(result.exit));
      expect(result.exit.value.completedActor).toEqual(actor);
      expect(result.resumed).toEqual({ actor });
      expect(result.verificationUrls).toEqual([`${target.probeUrl}/api/auth/magic-link/verify?token=${linkCanary}`]);
      expect(result.sentCookies.at(-1)).toBe(cookieHeader);

      for (const canary of [cookieCanary, capabilityCanary, linkCanary, transportCanary]) {
        expect(result.serialized).not.toContain(canary);
      }
    }),
  );
});
