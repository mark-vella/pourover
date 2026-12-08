import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as References from "effect/References";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import * as HtmlLocator from "effect/ui/html/testing/HtmlLocator";
import * as HtmlPlay from "effect/ui/html/testing/HtmlPlay";
import * as Router from "effect/ui/Router";
import * as Locator from "effect/ui/testing/Locator";
import * as TestHost from "effect/ui/testing/TestHost";

import * as InMemory from "@alchemy.run/domain/InMemory";
import { describe, expect, it } from "@effect/vitest";

import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { OnboardingForbidden } from "@pourover/onboarding/OnboardingForbidden.rejection";
import type { Progress } from "@pourover/onboarding/Progress";
import { type Session, AuthenticationUnavailable as SessionUnavailable } from "@pourover/onboarding/Session.middleware";

import { App, appProps } from "./App.ts";
import { ApplicationRoute, readableHref } from "./routes.ts";
import { AuthSession, type AuthSessionService, AuthenticationUnavailable } from "./service/AuthSession.ts";
import { Onboarding, type OnboardingService, OnboardingUnavailable } from "./service/Onboarding.ts";
import {
  clientOnInMemory,
  samActor,
  signedInAsSam,
  signedInAt,
  signedOut as withoutSession,
} from "./testing/hostedOnboarding.ts";

/** Runs `effect` in what `layer` builds, for this test's scope. */
const within =
  <ROut, E2, RIn>(layer: Layer.Layer<ROut, E2, RIn>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(Layer.build(layer), (context) => Effect.provideContext(effect, context));

const { label, role } = HtmlLocator;

/** What the app asked of its services, in order: `start`, `stop`, `signIn`, `signOut`, `email`, `reset <token>`. */
class Calls extends Context.Service<Calls, Ref.Ref<ReadonlyArray<string>>>()("@pourover/www-app/App.play.test/Calls") {}

const record = (calls: Ref.Ref<ReadonlyArray<string>>, call: string) => Ref.update(calls, Array.append(call));

const callsOf = Effect.fnUntraced(function* (name: string) {
  const calls = yield* Calls;
  const made = yield* Ref.get(calls);

  return Array.filter(made, (call) => call === name);
});

const unused = Effect.die("not used by this test");

type Answers = Readonly<{
  start: (start: ReturnType<OnboardingService["start"]>) => ReturnType<OnboardingService["start"]>;
  current: AuthSessionService["current"];
  signIn: AuthSessionService["signIn"];
  signOut: AuthSessionService["signOut"];
  signedInEmail: AuthSessionService["signedInEmail"];
  stopReminders: (stop: Effect.Effect<void>) => Effect.Effect<void>;
}>;

const answers: Answers = {
  start: (start) => start,
  current: Effect.succeedNone,
  signIn: () => Effect.succeed(samActor),
  signOut: Effect.void,
  signedInEmail: Effect.succeedSome("sam@example.com"),
  stopReminders: (stop) => stop,
};

/** Who is signed in and how each call answers, recording each call in `Calls`. */
const authSession = (given: Answers) =>
  Layer.effect(
    AuthSession,
    Effect.gen(function* () {
      const calls = yield* Calls;

      return {
        current: given.current,
        signIn: (input) => Effect.andThen(record(calls, "signIn"), given.signIn(input)),
        signUp: () => unused,
        sendMagicLink: () => unused,
        signOut: Effect.andThen(record(calls, "signOut"), given.signOut),
        signedInEmail: Effect.andThen(record(calls, "email"), given.signedInEmail),
        requestPasswordReset: () => unused,
        resetPassword: ({ token }) => record(calls, `reset ${Redacted.value(token)}`),
        changePassword: () => unused,
      };
    }),
  );

/** The real onboarding model's client, each start and end of a progress watch recorded as `watch` and `watch ended`. */
const recordedClient = (session: Layer.Layer<Session>) =>
  Layer.effect(
    ClientOnboardingApi.Client,
    Effect.gen(function* () {
      const calls = yield* Calls;
      const client = yield* ClientOnboardingApi.Client;

      return {
        ...client,
        ClientProgress: {
          ...client.ClientProgress,
          watch: (key, options) =>
            client.ClientProgress.watch(key, options).pipe(
              Stream.onStart(record(calls, "watch")),
              Stream.ensuring(record(calls, "watch ended")),
            ),
        },
      } satisfies typeof ClientOnboardingApi.Client.Service;
    }),
  ).pipe(
    Layer.provide(
      Layer.unwrap(Effect.sync(() => clientOnInMemory(session, InMemory.make({ now: () => signedInAt + 60_000 })))),
    ),
  );

/** The app's own onboarding service over the real onboarding model, each start and stop recorded. */
const onboarding = (given: Answers, session: Layer.Layer<Session>) =>
  Layer.effect(
    Onboarding,
    Effect.gen(function* () {
      const calls = yield* Calls;
      const real = yield* Onboarding.make;

      return {
        ...real,
        start: (input) => Effect.andThen(record(calls, "start"), given.start(real.start(input))),
        stopReminders: (input) => Effect.andThen(given.stopReminders(record(calls, "stop")), real.stopReminders(input)),
      };
    }),
  ).pipe(Layer.provideMerge(recordedClient(session)));

/** The whole app's world at `url`: the Router there, the services, and the test host beneath them. */
const world = (url: string, given: Partial<Answers> = {}, session: Layer.Layer<Session> = signedInAsSam) => {
  const all = { ...answers, ...given };

  return Layer.mergeAll(
    authSession(all),
    onboarding(all, session),
    Router.memory({ routes: ApplicationRoute, url }),
  ).pipe(Layer.provideMerge(recording), Layer.provideMerge(TestHost.layer()));
};

const signedIn = { current: Effect.succeedSome(samActor) };

const signedOut = { current: Effect.succeedNone };

const recording = Layer.effect(Calls, Ref.make<ReadonlyArray<string>>([]));

/** The answer a test holds back and gives when it chooses. */
class Answered extends Context.Service<Answered, Deferred.Deferred<void, AuthenticationUnavailable>>()(
  "@pourover/www-app/App.play.test/Answered",
) {}

/** The world at `url`, with answers that wait for the test's `Answered`. */
const worldAnswering = (
  url: string,
  given: (answered: Deferred.Deferred<void, AuthenticationUnavailable>) => Partial<Answers>,
) =>
  Layer.unwrap(
    Effect.map(Deferred.make<void, AuthenticationUnavailable>(), (answered) =>
      world(url, given(answered)).pipe(Layer.provideMerge(Layer.succeed(Answered, answered))),
    ),
  );

/** Waits for the test's answer the first time, and answers at once after it. */
const firstWaits = (answered: Deferred.Deferred<void, AuthenticationUnavailable>) =>
  Effect.flatMap(Deferred.isDone(answered), (done) => (done ? Effect.void : Deferred.await(answered)));

const currentUrl = Effect.map(Router.Router, (router) => router.location().url);

const push = Effect.fnUntraced(function* (url: string) {
  const router = yield* Router.Router;

  yield* router.navigate(url);
  yield* TestHost.settle;
});

const shown = Locator.text;

const onboardingHeading = role("heading", { name: "Tell us about you" });

const signInHeading = role("heading", { name: "Sign In" });

/** A start's reply, for a test that lets the start succeed while the session refuses everything else. */
const startReply: Progress = { state: "not-started", next: ["profile"] };

const remindersOff = "Reminder emails are off.";

const expiredLink =
  "That sign-in link has expired or was already used. To delete your account, type your email address again.";

const notFound = (path: string) => `The path "${path}" was not found.`;

describe("landing", () => {
  it.effect.each(["/onboarding", "/account"])("a signed-out visit to %s opens the login page at /login", (url) =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);

      yield* play.expect(signInHeading).toExist();

      const at = yield* currentUrl;

      expect({ url: at, title: play.root.head().title }).toStrictEqual({
        url: "/login",
        title: "Login | Pourover",
      });
    }).pipe(within(world(url))),
  );

  it.effect.each([
    { url: "/", landsAt: "/onboarding", text: "Tell us about you", stops: 0, title: "Onboarding | Pourover" },
    { url: "/onboarding", landsAt: "/onboarding", text: "Tell us about you", stops: 0, title: "Onboarding | Pourover" },
    {
      url: "/onboarding?stop-reminders",
      landsAt: "/onboarding",
      text: remindersOff,
      stops: 1,
      title: "Onboarding | Pourover",
    },
    {
      url: "/login?stop-reminders=",
      landsAt: "/onboarding",
      text: remindersOff,
      stops: 1,
      title: "Onboarding | Pourover",
    },
    {
      url: "/account",
      landsAt: "/account",
      text: "Signed in as sam@example.com",
      stops: 0,
      title: "Account | Pourover",
    },
    {
      url: "/reset-password?token=Rk8sWz4y",
      landsAt: "/account",
      text: "Signed in as sam@example.com",
      stops: 0,
      title: "Account | Pourover",
    },
    { url: "/missing", landsAt: "/missing", text: notFound("/missing"), stops: 0, title: "NotFound | Pourover" },
  ])("a signed-in visit to $url lands at $landsAt and starts or resumes the workflow once", (landing) =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);

      yield* play.expect(shown(landing.text)).toExist();

      const starts = yield* callsOf("start");
      const stops = yield* callsOf("stop");

      const at = yield* currentUrl;

      expect({ url: at, title: play.root.head().title, starts: starts.length, stops: stops.length }).toStrictEqual({
        url: landing.landsAt,
        title: landing.title,
        starts: 1,
        stops: landing.stops,
      });
    }).pipe(within(world(landing.url, signedIn))),
  );

  it.effect(
    "a signed-in visit to an expired sign-in link says so once on the account page and clears the address",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, appProps);

        yield* play.expect(shown(expiredLink)).toExist();
        yield* play.expect(role("alert")).toHaveCount(1);

        const reads = yield* callsOf("email");
        const starts = yield* callsOf("start");

        const at = yield* currentUrl;

        expect({ url: at, reads: reads.length, starts: starts.length }).toStrictEqual({
          url: "/account",
          reads: 1,
          starts: 1,
        });
      }).pipe(within(world("/account?error=INVALID_TOKEN", signedIn))),
  );

  it.effect.each([
    { failure: OnboardingForbidden.make({}), logLevel: "Error" },
    { failure: SessionUnavailable.make({}), logLevel: "Warn" },
    { failure: OnboardingUnavailable.make({}), logLevel: "Warn" },
  ])("a signed-in visit to /account whose start fails with $failure._tag logs it and stays", (landing) =>
    Effect.gen(function* () {
      const logs: globalThis.Array<unknown> = [];

      const logger = Logger.make(({ logLevel, message, fiber }) => {
        const annotations = fiber.getRef(References.CurrentLogAnnotations);

        logs.push({ logLevel, message, userId: annotations["userId"], error: annotations["error"] });
      });

      const at = yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, appProps);

        yield* play.expect(shown("Signed in as sam@example.com")).toExist();
        yield* TestHost.settle;

        return yield* currentUrl;
      }).pipe(Effect.provideService(References.CurrentLoggers, new Set([logger])));

      expect({ url: at, logs }).toStrictEqual({
        url: "/account",
        logs: [
          {
            logLevel: landing.logLevel,
            message: ["Onboarding start failed"],
            userId: "u-sam",
            error: landing.failure._tag,
          },
        ],
      });
    }).pipe(within(world("/account", { ...signedIn, start: () => Effect.fail(landing.failure) }))),
  );

  it.effect("a signed-in visit to /account whose start finds the session lost lands on the login page", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);

      yield* play.expect(signInHeading).toExist();
      yield* TestHost.settle;

      const starts = yield* callsOf("start");
      const at = yield* currentUrl;

      expect({ url: at, starts: starts.length }).toStrictEqual({ url: "/login", starts: 1 });
    }).pipe(within(world("/account", signedIn, withoutSession))),
  );

  it.effect("a signed-out visit to the stop link keeps the stop through the login page and the sign-in", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);

      yield* play.expect(signInHeading).toExist();
      const atLogin = yield* currentUrl;

      yield* play.type(label("Email"), "sam@example.com");
      yield* play.type(label("Password"), "correct horse");
      yield* play.submit(role("form"));
      yield* play.expect(shown(remindersOff)).toExist();

      const stops = yield* callsOf("stop");

      const at = yield* currentUrl;

      expect({ atLogin, atOnboarding: at, stops: stops.length }).toStrictEqual({
        atLogin: "/login?stop-reminders=",
        atOnboarding: "/onboarding",
        stops: 1,
      });
    }).pipe(within(world("/onboarding?stop-reminders"))),
  );

  it.effect("a reset link keeps its token for the form after the address loses it", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);

      yield* play.expect(role("heading", { name: "Choose a new password" })).toExist();
      const address = yield* currentUrl;

      yield* play.type(label("New password"), "a fresh browser password");
      yield* play.submit(role("form"));
      yield* play.expect(signInHeading).toExist();

      const resets = yield* callsOf("reset Rk8sWz4y");

      expect({ address, resets: resets.length }).toStrictEqual({ address: "/reset-password", resets: 1 });
    }).pipe(within(world("/reset-password?token=Rk8sWz4y"))),
  );

  it.effect("a reset page without a token asks for a new link", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);

      yield* play.expect(role("heading", { name: "Reset your password" })).toExist();

      const at = yield* currentUrl;

      expect(at).toBe("/reset-password");
    }).pipe(within(world("/reset-password"))),
  );

  it.effect("a doubled leading slash opens the page after it, and the address drops the extra slash", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);

      yield* play.expect(signInHeading).toExist();
      yield* TestHost.settle;

      const at = yield* currentUrl;

      expect(at).toBe("/login");
    }).pipe(within(world("//login", signedOut))),
  );

  it.effect("a reset link whose token does not decode asks for a new link, and the address drops the token", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);

      yield* play.expect(role("heading", { name: "Reset your password" })).toExist();
      yield* TestHost.settle;

      const at = yield* currentUrl;
      const calls = yield* Calls;
      const made = yield* Ref.get(calls);

      expect({ at, made }).toStrictEqual({ at: "/reset-password", made: [] });
    }).pipe(within(world("/reset-password?token=%zz"))),
  );

  it.effect.each([
    { url: "/%zz", session: "signed out", path: "/%zz", back: "Go Home" },
    { url: "/login/%zz", session: "signed out", path: "/login/%zz", back: "Go Home" },
    { url: "/reset-password/%zz?token=Rk8sWz4y", session: "signed out", path: "/reset-password/%zz", back: "Go Home" },
    { url: "/%zz", session: "signed in", path: "/%zz", back: "Go to onboarding" },
    {
      url: "/reset-password/%zz?token=Rk8sWz4y",
      session: "signed in",
      path: "/reset-password/%zz",
      back: "Go to onboarding",
    },
  ])("an address whose path does not decode, $url, made readable, shows the 404 $session", (address) =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);

      yield* play.expect(shown(notFound(address.path))).toExist();
      yield* play.expect(role("link", { name: address.back })).toExist();
    }).pipe(within(world(readableHref(address.url), address.session === "signed in" ? signedIn : signedOut))),
  );

  it.effect("a reset link whose path does not decode opens the 404 and keeps its token in the address", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);

      yield* play.expect(shown(notFound("/reset-password/%zz"))).toExist();
      yield* TestHost.settle;

      const at = yield* currentUrl;

      expect(at).toBe("/reset-password/%25zz?token=Rk8sWz4y");
    }).pipe(within(world(readableHref("/reset-password/%zz?token=Rk8sWz4y"), signedOut))),
  );

  it.effect("appProps carries who the session check found, and none when signed out or when the check fails", () =>
    Effect.gen(function* () {
      const found = (current: AuthSessionService["current"]) =>
        appProps.pipe(
          Effect.map(({ maybeActor }) => maybeActor),
          within(authSession({ ...answers, current }).pipe(Layer.provide(recording))),
        );

      const whenFound = yield* found(Effect.succeedSome(samActor));
      const whenSignedOut = yield* found(Effect.succeedNone);
      const whenFailed = yield* found(AuthenticationUnavailable.make({}).pipe(Effect.fail));

      expect([whenFound, whenSignedOut, whenFailed]).toStrictEqual([
        Option.some(samActor),
        Option.none(),
        Option.none(),
      ]);
    }).pipe(within(Router.memory({ routes: ApplicationRoute, url: "/" }))),
  );
});

describe("document title", () => {
  it.effect.each([
    { url: "/", session: "signed out", shows: role("heading", { name: "Welcome to Pourover" }), title: "Pourover" },
    { url: "/login", session: "signed out", shows: signInHeading, title: "Login | Pourover" },
    {
      url: "/reset-password?token=Rk8sWz4y",
      session: "signed out",
      shows: role("heading", { name: "Choose a new password" }),
      title: "ResetPassword | Pourover",
    },
    { url: "/missing", session: "signed out", shows: shown(notFound("/missing")), title: "NotFound | Pourover" },
    { url: "/onboarding", session: "signed in", shows: onboardingHeading, title: "Onboarding | Pourover" },
    {
      url: "/account",
      session: "signed in",
      shows: shown("Signed in as sam@example.com"),
      title: "Account | Pourover",
    },
    { url: "/missing", session: "signed in", shows: shown(notFound("/missing")), title: "NotFound | Pourover" },
  ] as const)("$url, $session, is titled $title", ({ url, session, shows, title }) =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);

      yield* play.expect(shows).toExist();

      expect(play.root.head().title).toBe(title);
    }).pipe(within(world(url, session === "signed in" ? signedIn : signedOut))),
  );
});

describe("in the app", () => {
  it.effect("a successful sign-in lands on onboarding, which starts the workflow", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);

      yield* play.type(label("Email"), "sam@example.com");
      yield* play.type(label("Password"), "correct horse");
      yield* play.submit(role("form"));
      yield* play.expect(onboardingHeading).toExist();
      yield* play.expect(role("button", { name: "Sign Out" })).toExist();

      const starts = yield* callsOf("start");
      const stops = yield* callsOf("stop");

      const at = yield* currentUrl;

      expect({
        url: at,
        title: play.root.head().title,
        starts: starts.length,
        stops: stops.length,
      }).toStrictEqual({ url: "/onboarding", title: "Onboarding | Pourover", starts: 1, stops: 0 });
    }).pipe(within(world("/login"))),
  );

  it.effect.each(["/onboarding?stop-reminders", "/login?stop-reminders="])(
    "a signed-in client who follows %s inside the app stops reminders once, and the address loses the link",
    (link) =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, appProps);

        yield* play.expect(onboardingHeading).toExist();
        yield* push(link);
        yield* play.expect(shown(remindersOff)).toExist();
        yield* play.expect(onboardingHeading).toExist();

        const stops = yield* callsOf("stop");

        const at = yield* currentUrl;

        expect({ url: at, stops: stops.length }).toStrictEqual({ url: "/onboarding", stops: 1 });
      }).pipe(within(world("/onboarding", signedIn))),
  );

  it.effect("following the stop link again while the first stop runs sends no second stop", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);
      const answered = yield* Answered;

      yield* play.expect(onboardingHeading).toExist();
      yield* push("/onboarding?stop-reminders");
      yield* play.expect(shown("Turning off reminder emails...")).toExist();
      yield* push("/onboarding?stop-reminders");
      yield* Deferred.succeed(answered, undefined);
      yield* play.expect(shown(remindersOff)).toExist();

      const stops = yield* callsOf("stop");

      expect(stops.length).toBe(1);
    }).pipe(
      within(
        worldAnswering("/onboarding", (answered) => ({
          ...signedIn,
          stopReminders: (stop) => Effect.andThen(stop, answered.pipe(Deferred.await, Effect.ignore)),
        })),
      ),
    ),
  );

  it.effect("a signed-in client who moves to /onboarding without the link sends no stop", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);

      yield* play.expect(onboardingHeading).toExist();
      yield* push("/account");
      yield* push("/onboarding");
      yield* play.expect(onboardingHeading).toExist();

      const stops = yield* callsOf("stop");

      expect(stops.length).toBe(0);
    }).pipe(within(world("/onboarding", signedIn))),
  );

  it.effect("a signed-out visitor who follows the stop link from home is sent to the login page with the link", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);

      yield* play.expect(role("heading", { name: "Welcome to Pourover" })).toExist();
      yield* push("/onboarding?stop-reminders");
      yield* play.expect(signInHeading).toExist();

      const at = yield* currentUrl;

      expect({ url: at, title: play.root.head().title }).toStrictEqual({
        url: "/login?stop-reminders=",
        title: "Login | Pourover",
      });
    }).pipe(within(world("/"))),
  );

  it.effect("the stop link followed while a sign-in is in flight reaches the sign-in without restarting it", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);
      const answered = yield* Answered;

      yield* play.type(label("Email"), "sam@example.com");
      yield* play.type(label("Password"), "correct horse");
      yield* play.submit(role("form"));
      yield* play.expect(role("button", { name: "Signing in..." })).toExist();
      yield* push("/login?stop-reminders=");
      yield* Deferred.succeed(answered, undefined);
      yield* play.expect(shown(remindersOff)).toExist();

      const signIns = yield* callsOf("signIn");
      const stops = yield* callsOf("stop");

      expect({ signIns: signIns.length, stops: stops.length }).toStrictEqual({ signIns: 1, stops: 1 });
    }).pipe(
      within(worldAnswering("/login", (answered) => ({ signIn: () => Effect.as(Deferred.await(answered), samActor) }))),
    ),
  );

  it.effect("a sign-in in flight still lands on onboarding when the visitor opens the home page meanwhile", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);
      const answered = yield* Answered;

      yield* play.type(label("Email"), "sam@example.com");
      yield* play.type(label("Password"), "correct horse");
      yield* play.submit(role("form"));
      yield* push("/");
      yield* play.expect(role("heading", { name: "Welcome to Pourover" })).toExist();
      yield* Deferred.succeed(answered, undefined);
      yield* play.expect(onboardingHeading).toExist();

      const at = yield* currentUrl;

      expect(at).toBe("/onboarding");
    }).pipe(
      within(worldAnswering("/login", (answered) => ({ signIn: () => Effect.as(Deferred.await(answered), samActor) }))),
    ),
  );

  it.effect("the password-changed notice survives the move from the reset page to the login page", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);

      yield* play.type(label("New password"), "a fresh browser password");
      yield* play.submit(role("form"));
      yield* play.expect(signInHeading).toExist();
      yield* play
        .expect(shown("Your password is changed, and every device was signed out. Sign in with your new password."))
        .toExist();

      const at = yield* currentUrl;

      expect(at).toBe("/login");
    }).pipe(within(world("/reset-password?token=Rk8sWz4y"))),
  );

  it.effect("signing out waits for its answer, offers a retry when it fails, and lands home once it succeeds", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);
      const answered = yield* Answered;

      yield* play.expect(onboardingHeading).toExist();
      yield* play.click(role("button", { name: "Sign Out" }));
      yield* play.expect(role("button", { name: "Signing out..." })).toHaveAttribute("aria-disabled", "true");
      yield* play.expect(onboardingHeading).toExist();
      yield* Deferred.fail(answered, AuthenticationUnavailable.make({}));
      yield* play.expect(shown("We could not confirm that you signed out. You may still be signed in.")).toExist();
      yield* play.expect(role("alert")).toHaveCount(1);
      yield* play.expect(role("heading", { name: "Welcome to Pourover" })).toBeAbsent();
      yield* play.click(role("button", { name: "Try again" }));
      yield* play.expect(role("heading", { name: "Welcome to Pourover" })).toExist();

      const signOuts = yield* callsOf("signOut");

      const at = yield* currentUrl;

      expect({ url: at, signOuts: signOuts.length }).toStrictEqual({ url: "/", signOuts: 2 });
    }).pipe(within(worldAnswering("/onboarding", (answered) => ({ ...signedIn, signOut: firstWaits(answered) })))),
  );

  it.effect("the account link opens the account page, and a deletion signs out onto the deleted notice", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);

      yield* play.expect(role("link", { name: "Account" })).toHaveAttribute("href", "/account");
      yield* push("/account");
      yield* play.expect(shown("Signed in as sam@example.com")).toExist();
      yield* play.type(label("To confirm, type your email address, sam@example.com"), "sam@example.com");
      yield* play.click(role("button", { name: "Delete my account" }));
      yield* play.expect(shown("Your account has been deleted.")).toExist();
      yield* play.expect(role("heading", { name: "Welcome to Pourover" })).toExist();
      yield* play.expect(role("link", { name: "Account" })).toBeAbsent();

      const at = yield* currentUrl;

      expect({ url: at, title: play.root.head().title }).toStrictEqual({ url: "/", title: "Pourover" });
    }).pipe(within(world("/onboarding", signedIn))),
  );

  it.effect("the account page asks who is signed in once, and not again while that read runs or after it", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, appProps);
      const answered = yield* Answered;

      yield* play.expect(onboardingHeading).toExist();
      yield* push("/account");
      yield* push("/onboarding");
      yield* push("/account");
      const whileReading = yield* callsOf("email");

      yield* Deferred.succeed(answered, undefined);
      yield* play.expect(shown("Signed in as sam@example.com")).toExist();
      yield* push("/onboarding");
      yield* push("/account");
      yield* play.expect(shown("Signed in as sam@example.com")).toExist();
      const afterwards = yield* callsOf("email");

      expect({ whileReading: whileReading.length, afterwards: afterwards.length }).toStrictEqual({
        whileReading: 1,
        afterwards: 1,
      });
    }).pipe(
      within(
        worldAnswering("/onboarding", (answered) => ({
          ...signedIn,
          signedInEmail: Effect.as(Deferred.await(answered), Option.some("sam@example.com")),
        })),
      ),
    ),
  );

  it.effect(
    "a watch refused for a lost session leads to the login page, and no watch starts again once the app settles",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, appProps);

        yield* play.expect(signInHeading).toExist();
        yield* TestHost.settle;

        const calls = yield* Calls;
        const made = yield* Ref.get(calls);
        const watches = Array.filter(made, (call) => String.startsWith("watch")(call));

        const at = yield* currentUrl;

        expect({ url: at, watches }).toStrictEqual({ url: "/login", watches: ["watch", "watch ended"] });
      }).pipe(within(world("/onboarding", { ...signedIn, start: () => Effect.succeed(startReply) }, withoutSession))),
  );

  it.effect(
    "a start that failed on the account page is retried when onboarding first opens, which shows the profile form",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, appProps);

        yield* play.expect(shown("Signed in as sam@example.com")).toExist();
        yield* TestHost.settle;
        yield* push("/onboarding");
        yield* play.expect(onboardingHeading).toExist();

        const starts = yield* callsOf("start");

        expect(starts.length).toBe(2);
      }).pipe(
        within(
          worldAnswering("/account", (answered) => ({
            ...signedIn,
            start: (started) =>
              Effect.flatMap(Deferred.isDone(answered), (done) =>
                done
                  ? started
                  : Deferred.succeed(answered, undefined).pipe(
                      Effect.andThen(Effect.fail(OnboardingUnavailable.make({}))),
                    ),
              ),
          })),
        ),
      ),
  );

  it.effect("a link to a path that does not decode opens the 404 in the app, with no page load", () =>
    Effect.gen(function* () {
      const history = Router.memoryHistory("/");

      const at = yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(App, appProps);

        yield* play.expect(role("heading", { name: "Welcome to Pourover" })).toExist();
        yield* push("/%zz");
        yield* play.expect(shown(notFound("/%zz"))).toExist();

        return yield* currentUrl;
      }).pipe(
        within(
          Layer.mergeAll(
            authSession(answers),
            onboarding(answers, signedInAsSam),
            Router.memory({ routes: ApplicationRoute, history }),
          ).pipe(Layer.provideMerge(recording), Layer.provideMerge(TestHost.layer())),
        ),
      );

      expect({ at, loaded: history.loaded() }).toStrictEqual({ at: "/%zz", loaded: [] });
    }),
  );
});
