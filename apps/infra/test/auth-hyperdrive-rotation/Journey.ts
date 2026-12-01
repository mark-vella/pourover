import * as Effect from "effect/Effect";
import * as Cookies from "effect/http/Cookies";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import { openBrowser, sessionCookie } from "../Scenario.ts";
import type { RunId } from "./Probe.ts";
import { probeAt } from "./ProbeRequest.ts";

type JourneyTarget = {
  readonly probeUrl: string | undefined;
  readonly capability: Redacted.Redacted;
};

const probe = (deployed: JourneyTarget, path: string, cookie = "") =>
  probeAt(deployed.probeUrl, deployed.capability, path, cookie);

export class JourneyResponseInvalid extends Schema.TaggedError<
  JourneyResponseInvalid,
  { readonly brand: unique symbol }
>()("Rotation.JourneyResponseInvalid", { operation: Schema.Literals(["link", "complete"]) }) {}

const ActorRead = Schema.Literals(["kept-session", "after-sign-in", "after-completion", "after-sign-out"]);

const ActorFailure = Schema.Struct({ failure: Schema.Literals(["SessionLookupFailed", "RpcClientError"]) });

export class ActorResponseInvalid extends Schema.TaggedError<ActorResponseInvalid, { readonly brand: unique symbol }>()(
  "Rotation.ActorResponseInvalid",
  {
    stage: ActorRead,
    status: Schema.Literal(200),
    response: Schema.Literals(["SessionLookupFailed", "RpcClientError", "unrecognized"]),
  },
) {}

const LinkBody = Schema.Struct({ kind: Schema.Literal("magic-link"), url: Schema.String });

const awaitLink = (deployed: JourneyTarget, email: string) =>
  probe(deployed, `/auth/link?email=${encodeURIComponent(email)}`).pipe(
    Effect.flatMap((body) =>
      Schema.decodeUnknownEffect(LinkBody)(body).pipe(
        Effect.mapError(() => JourneyResponseInvalid.make({ operation: "link" })),
      ),
    ),
    Effect.retry(Schedule.spaced("1 second").pipe(Schedule.upTo({ duration: "90 seconds" }))),
  );

const ActorBody = Schema.Struct({
  actor: Schema.NullOr(
    Schema.Struct({
      userId: Schema.String,
      role: Schema.Literal("client"),
      status: Schema.Literals(["created", "onboarded"]),
    }),
  ),
});

export const actorAt = (deployed: JourneyTarget, cookie: Redacted.Redacted, stage: typeof ActorRead.Type) =>
  probe(deployed, "/auth/actor", Redacted.value(cookie)).pipe(
    Effect.flatMap((body) =>
      Schema.decodeUnknownEffect(ActorBody)(body).pipe(
        Effect.mapError(() =>
          ActorResponseInvalid.make({
            stage,
            status: 200,
            response: Option.match(Schema.decodeUnknownOption(ActorFailure)(body), {
              onNone: () => "unrecognized" as const,
              onSome: ({ failure }) => failure,
            }),
          }),
        ),
      ),
    ),
  );

const CompletedBody = Schema.Struct({ completed: Schema.Literal(true) });

export const journeyAt = Effect.fn("journey")(function* (
  deployed: JourneyTarget,
  runId: RunId,
  label: string,
  signOut: boolean,
) {
  if (deployed.probeUrl === undefined) {
    return yield* Effect.die("The probe Worker has no URL.");
  }

  const currentStep = yield* Ref.make("start");

  const browser = yield* openBrowser({ origin: new URL(deployed.probeUrl).origin, currentStep }).pipe(
    Effect.withTracerEnabled(false),
  );

  const email = `g2a-${label}-${runId}@example.com`;

  const requested = yield* browser
    .post("request a magic link", "/api/auth/sign-in/magic-link", { email })
    .pipe(Effect.withTracerEnabled(false));

  const link = yield* awaitLink(deployed, email);

  const verificationUrl = yield* Effect.try({
    try: () => new URL(link.url, browser.origin),
    catch: () => JourneyResponseInvalid.make({ operation: "link" }),
  });

  const verified = yield* browser
    .get("open the magic link", verificationUrl.href)
    .pipe(Effect.withTracerEnabled(false));

  const cookies = yield* browser.cookies;
  const cookie = Cookies.fromIterable(cookies).pipe(Cookies.toCookieHeader, Redacted.make);
  const created = yield* actorAt(deployed, cookie, "after-sign-in");

  const completed = yield* probe(deployed, "/auth/complete", Redacted.value(cookie)).pipe(
    Effect.flatMap((body) =>
      Schema.decodeUnknownEffect(CompletedBody)(body).pipe(
        Effect.mapError(() => JourneyResponseInvalid.make({ operation: "complete" })),
      ),
    ),
  );

  const completedActor = yield* actorAt(deployed, cookie, "after-completion");

  const signingOut = signOut
    ? browser.post("sign out", "/api/auth/sign-out", {}).pipe(Effect.withTracerEnabled(false))
    : Effect.void;

  const signedOut = yield* signingOut;
  const replaying = signOut ? actorAt(deployed, cookie, "after-sign-out") : Effect.void;
  const replayed = yield* replaying;

  return {
    requested: requested.status,
    linkKind: link.kind,
    verified: { status: verified.status, sessionCookieSet: verified.setCookies.includes(sessionCookie) },
    created: created.actor,
    completed,
    completedActor: completedActor.actor,
    signedOut: signedOut === undefined ? null : signedOut.status,
    replayed: replayed === undefined ? "not signed out" : replayed.actor,
    cookie,
  };
});
