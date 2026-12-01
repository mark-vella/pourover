import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import { makeClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";
import type { StepFailure } from "@pourover/www-app/service/Onboarding";

import { probeAt } from "../auth-hyperdrive-rotation/ProbeRequest.ts";
import {
  type Browser,
  type Link,
  ScenarioStepFailed,
  SignedUp,
  decodeSessionUser,
  meAs,
  openAppOnboarding,
  openBrowser,
  openLink,
  password,
  passwordUser,
  progressSummary,
  sessionCookie,
  signIn,
  signUp,
  signedInRedirect,
  viewLink,
  watchProgress,
} from "../Scenario.ts";

export type ServingTarget = {
  readonly appUrl: string;
  readonly probeUrl: string | undefined;
  readonly capability: Redacted.Redacted;
};

export class ServingResponseInvalid extends Schema.TaggedError<
  ServingResponseInvalid,
  { readonly brand: unique symbol }
>()("Serving.ResponseInvalid", { operation: Schema.Literals(["link", "watch"]) }) {}

export class LinkNotRecorded extends Schema.TaggedError<LinkNotRecorded, { readonly brand: unique symbol }>()(
  "Serving.LinkNotRecorded",
  { kind: Schema.Literals(["verification", "magic-link", "password-reset"]) },
) {}

const landing = "/onboarding";

const ada = { displayName: "Ada", countryCode: "MT" } as const;

const recorderPollBudget = "90 seconds";

const completionBudget = "180 seconds";

const LinkBody = Schema.NullOr(
  Schema.Struct({ kind: Schema.Literals(["verification", "magic-link", "password-reset"]), url: Schema.String }),
);

const decodeLinkBody = Schema.decodeUnknownEffect(LinkBody);

const decodeStatusBody = Schema.decodeUnknownOption(Schema.Struct({ status: Schema.Boolean }));

const decodeSuccessBody = Schema.decodeUnknownOption(Schema.Struct({ success: Schema.Boolean }));

const decodeSignedUp = Schema.decodeUnknownEffect(SignedUp);

const privately = Effect.withTracerEnabled(false);

const awaitLink = (target: ServingTarget, origin: string, email: string, kind: Link["kind"]) =>
  probeAt(target.probeUrl, target.capability, `/mail/link?email=${encodeURIComponent(email)}`).pipe(
    Effect.flatMap((body) =>
      decodeLinkBody(body).pipe(Effect.mapError(() => ServingResponseInvalid.make({ operation: "link" }))),
    ),
    Effect.flatMap((recorded): Effect.Effect<Link, LinkNotRecorded | ServingResponseInvalid> =>
      recorded !== null && recorded.kind === kind
        ? Effect.try({
            try: (): Link => ({ kind: recorded.kind, url: new URL(recorded.url, origin) }),
            catch: () => ServingResponseInvalid.make({ operation: "link" }),
          })
        : Effect.fail(LinkNotRecorded.make({ kind })),
    ),
    Effect.retry({
      while: (error) => Predicate.isTagged(error, "Serving.LinkNotRecorded"),
      schedule: Schedule.spaced("1 second").pipe(Schedule.upTo({ duration: recorderPollBudget })),
    }),
  );

export type OpenOnboarding = typeof openAppOnboarding;

const onboardingStep = <A, E extends StepFailure>(
  currentStep: Ref.Ref<string>,
  step: string,
  effect: Effect.Effect<A, E>,
) =>
  Ref.set(currentStep, step).pipe(
    Effect.andThen(effect),
    Effect.mapError((error) =>
      ScenarioStepFailed.make({
        step,
        status: null,
        guidance: `The www-app Onboarding service failed with ${error._tag}.`,
      }),
    ),
    privately,
  );

const emailFor = (journey: string, runId: string) => `g2serve-${journey}-${runId}@example.com`;

export const passwordJourney = Effect.fn("Serving.passwordJourney")(function* (
  target: ServingTarget,
  runId: string,
  openOnboarding: OpenOnboarding = openAppOnboarding,
) {
  const origin = new URL(target.appUrl).origin;
  const currentStep = yield* Ref.make("start");
  const email = emailFor("password", runId);
  const signingUp = yield* openBrowser({ origin, currentStep });

  const signedUp = yield* signUp(signingUp, { ...passwordUser(email), callbackURL: landing }).pipe(privately);

  const { token, user } = yield* decodeSignedUp(signedUp.body).pipe(
    Effect.mapError(() =>
      ScenarioStepFailed.make({
        step: "sign up",
        status: signedUp.status,
        guidance: "Better Auth did not answer sign up with a new user. Search the auth Worker's logs for this request.",
      }),
    ),
  );

  const link = yield* awaitLink(target, origin, email, "verification");
  const verified = yield* openLink(signingUp, "open the verification link", link).pipe(privately);

  const browser = yield* openBrowser({ origin, currentStep });
  const signedIn = yield* signIn(browser, "sign in with the password", { email, password }).pipe(privately);
  const session = yield* browser.get("GET /api/auth/get-session", "/api/auth/get-session").pipe(privately);
  const created = yield* meAs(browser, "GET /api/me after signing in").pipe(privately);

  const userId = UserId.make(user.id);
  const onboarding = yield* openOnboarding(browser).pipe(privately);
  const watched = yield* watchProgress({ currentStep }, onboarding.watch(userId)).pipe(privately);

  yield* watched.reached("watch the new workflow", ["not-started", ["profile"]], "30 seconds").pipe(privately);

  const started = yield* onboardingStep(currentStep, "start onboarding", onboarding.start({ userId }));

  yield* watched.reached("watch the start", ["in-progress", ["profile"]], "30 seconds").pipe(privately);

  const savedId = yield* makeClientCommandId(userId);

  const saved = yield* onboardingStep(
    currentStep,
    "save the profile",
    onboarding.saveProfile({ userId, profile: ada, commandId: savedId }),
  );

  yield* watched
    .reached("watch the saved profile", ["in-progress", ["profile", "terms"]], "30 seconds")
    .pipe(privately);

  const acceptedId = yield* makeClientCommandId(userId);

  const accepted = yield* onboardingStep(
    currentStep,
    "accept the terms",
    onboarding.acceptTerms({ userId, commandId: acceptedId }),
  );

  yield* watched
    .reached("watch the accepted terms", ["in-progress", ["profile", "submit"]], "30 seconds")
    .pipe(privately);

  const submittedId = yield* makeClientCommandId(userId);
  const submitted = yield* onboardingStep(currentStep, "submit", onboarding.submit({ userId, commandId: submittedId }));

  const transitions = yield* watched
    .reached("watch the account write complete the workflow", ["completed", []], completionBudget)
    .pipe(privately);

  const fresh = yield* openOnboarding(browser).pipe(privately);

  const stored = yield* fresh.watch(userId).pipe(
    Stream.runHead,
    Effect.mapError(() => ServingResponseInvalid.make({ operation: "watch" })),
    privately,
  );

  const completed = yield* meAs(browser, "GET /api/me after completing").pipe(privately);
  const signedInCookies = yield* browser.cookies;
  const signedOut = yield* browser.post("sign out", "/api/auth/sign-out", {}).pipe(privately);
  const replay = yield* openBrowser({ origin, currentStep });

  yield* replay.replaceCookies(signedInCookies);

  const replayed = yield* meAs(replay, "GET /api/me with the cookie from before sign-out").pipe(privately);

  return {
    email,
    signedUp: {
      status: signedUp.status,
      setCookies: signedUp.setCookies,
      sessionTokenIssued: token !== null,
      email: user.email,
      role: user.role,
      emailVerified: user.emailVerified,
      userId: user.id,
    },
    link: viewLink(link),
    verified: signedInRedirect(verified),
    signedIn: { status: signedIn.status, sessionCookieSet: signedIn.setCookies.includes(sessionCookie) },
    session: {
      status: session.status,
      user: Option.getOrNull(Option.map(decodeSessionUser(session.body), ({ user: seen }) => seen)),
    },
    created,
    replies: Array.map([started, saved, accepted, submitted], progressSummary),
    transitions,
    stored: Option.getOrNull(Option.map(stored, progressSummary)),
    completed,
    signedOut: { status: signedOut.status, body: Option.getOrNull(decodeSuccessBody(signedOut.body)) },
    replayed,
  };
}, Effect.scoped);

export const magicLinkJourney = Effect.fn("Serving.magicLinkJourney")(function* (target: ServingTarget, runId: string) {
  const origin = new URL(target.appUrl).origin;
  const currentStep = yield* Ref.make("start");
  const email = emailFor("magic", runId);
  const browser: Browser = yield* openBrowser({ origin, currentStep });

  const requested = yield* browser
    .post("request a magic link", "/api/auth/sign-in/magic-link", { email, callbackURL: landing })
    .pipe(privately);

  const link = yield* awaitLink(target, origin, email, "magic-link");
  const verified = yield* openLink(browser, "open the magic link", link).pipe(privately);
  const me = yield* meAs(browser, "GET /api/me after the magic link").pipe(privately);

  return {
    email,
    requested: { status: requested.status, body: Option.getOrNull(decodeStatusBody(requested.body)) },
    link: viewLink(link),
    verified: signedInRedirect(verified),
    me,
  };
});
