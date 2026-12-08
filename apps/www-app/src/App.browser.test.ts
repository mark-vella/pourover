import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as References from "effect/References";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import * as BrowserHost from "effect/ui/html/BrowserHost";

import * as InMemory from "@alchemy.run/domain/InMemory";
import { describe, expect, it, vi } from "@effect/vitest";

import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import type { Session } from "@pourover/onboarding/Session.middleware";

import { App, appProps } from "./App.ts";
import { ApplicationRouter } from "./router.ts";
import { AuthSession, type AuthSessionService } from "./service/AuthSession.ts";
import { Onboarding, type OnboardingService } from "./service/Onboarding.ts";
import { clientOnInMemory, sam, samActor, signedInAsSam, signedInAt, signedOut } from "./testing/hostedOnboarding.ts";

type OnboardingClient = typeof ClientOnboardingApi.Client.Service;

/** Runs `effect` in what `layer` builds, for this test's scope. */
const within =
  <ROut, E2, RIn>(layer: Layer.Layer<ROut, E2, RIn>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(Layer.build(layer), (context) => Effect.provideContext(effect, context));

const unused = Effect.die("not used by this test");

const notFound = (path: string) => `The path "${path}" was not found.`;

/** Each start and end of the page's watch, in order, with the address it started at. */
class WatchRuns extends Context.Service<WatchRuns, Queue.Queue<string>>()(
  "@pourover/www-app/App.browser.test/WatchRuns",
) {}

const authSession = (current: AuthSessionService["current"], signOut: AuthSessionService["signOut"]) =>
  Layer.succeed(AuthSession, {
    current,
    signIn: () => unused,
    signUp: () => unused,
    sendMagicLink: () => unused,
    signOut,
    signedInEmail: Effect.succeedSome("sam@example.com"),
    requestPasswordReset: () => unused,
    resetPassword: () => unused,
    changePassword: () => unused,
  });

/** The real onboarding model on a platform of its own, its watch recorded in `WatchRuns`. */
const hosted = (session: Layer.Layer<Session>, signOut: Option.Option<Deferred.Deferred<void>>) =>
  Layer.effect(
    ClientOnboardingApi.Client,
    Effect.gen(function* () {
      const runs = yield* WatchRuns;
      const context = yield* Layer.build(clientOnInMemory(session, InMemory.make({ now: () => signedInAt + 60_000 })));
      const client = Context.get(context, ClientOnboardingApi.Client);

      const ended = Effect.gen(function* () {
        const answered = yield* Effect.transposeOption(Option.map(signOut, Deferred.isDone));

        const run = Option.match(answered, {
          onNone: () => "ended",
          onSome: (done) => `ended, sign-out answered: ${done}`,
        });

        yield* Queue.offer(runs, run);
      });

      return {
        ...client,
        ClientProgress: {
          ...client.ClientProgress,
          watch: (key, options) =>
            client.ClientProgress.watch(key, options).pipe(
              Stream.onStart(Effect.suspend(() => Queue.offer(runs, `started ${key} at ${window.location.pathname}`))),
              Stream.ensuring(ended),
            ),
        },
      } satisfies OnboardingClient;
    }),
  );

/** The app's services over the real onboarding model, as `services.ts` composes them for the browser. */
const services = (
  current: AuthSessionService["current"],
  session: Layer.Layer<Session> = signedInAsSam,
  signOut: Option.Option<Deferred.Deferred<void>> = Option.none(),
  start: (started: ReturnType<OnboardingService["start"]>) => ReturnType<OnboardingService["start"]> = (started) =>
    started,
) =>
  Layer.mergeAll(
    authSession(
      current,
      Option.match(signOut, { onNone: () => Effect.void, onSome: (answered) => Deferred.await(answered) }),
    ),
    Layer.effect(
      Onboarding,
      Effect.map(Onboarding.make, (real) => ({ ...real, start: (input) => start(real.start(input)) })),
    ).pipe(Layer.provideMerge(hosted(session, signOut))),
  ).pipe(Layer.provideMerge(Layer.effect(WatchRuns, Queue.unbounded<string>())));

/** Mounts the app at `path` in this document, as the entry does, on the app's own browser Router. */
const openAt = Effect.fnUntraced(function* (path: string) {
  const container = yield* Effect.acquireRelease(
    Effect.sync(() => {
      window.history.replaceState(null, "", path);
      const element = document.createElement("div");
      document.body.append(element);

      return element;
    }),
    (element) =>
      Effect.sync(() => {
        element.remove();
        window.history.replaceState(null, "", "/");
      }),
  );

  // Built after the address is set, as the entry builds it once the page has loaded, and kept for the test.
  const router = yield* Layer.build(ApplicationRouter);

  yield* BrowserHost.mountEffect(App, appProps, container).pipe(Effect.provide(router));

  return container;
});

/** Completes once the container shows `text`, recording into `seen` what it shows after each change until then. */
const shows = (container: Element, text: string, seen: globalThis.Array<string> = []) =>
  Effect.callback<void>((resume) => {
    const isShown = () => String.includes(text)(container.textContent);

    const observer = new MutationObserver(() => {
      seen.push(container.textContent);

      if (isShown()) {
        observer.disconnect();
        resume(Effect.void);
      }
    });

    observer.observe(container, { childList: true, subtree: true, characterData: true, attributes: true });

    if (isShown()) {
      observer.disconnect();
      resume(Effect.void);
    }

    return Effect.sync(() => observer.disconnect());
  });

const click = (container: Element, selector: string, text: string) =>
  Effect.flatMap(
    Effect.fromOption(
      Array.findFirst(
        Array.fromIterable(container.querySelectorAll<HTMLElement>(selector)),
        (candidate) => String.trim(candidate.textContent) === text,
      ),
    ),
    (target) => Effect.sync(() => target.click()),
  );

/** The address changes without a link, as through back, forward or a typed address. */
const browseTo = (path: string) =>
  Effect.sync(() => {
    window.history.pushState(null, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  });

const nextRun = Effect.gen(function* () {
  const runs = yield* WatchRuns;

  return yield* Queue.take(runs);
});

const signedIn = Effect.succeedSome(samActor);

describe("the progress watch", () => {
  it.live("runs only on the onboarding page: it ends when the client leaves and starts again on return", () =>
    Effect.gen(function* () {
      const client = yield* ClientOnboardingApi.Client;
      yield* client.StartOnboarding({ userId: sam });

      const app = yield* openAt("/onboarding");
      const onOnboarding = yield* nextRun;
      yield* shows(app, "Tell us about you");

      yield* browseTo("/missing");
      const onMissing = yield* nextRun;
      yield* shows(app, notFound("/missing"));

      yield* click(app, "a", "Go to onboarding");
      const onReturn = yield* nextRun;
      yield* shows(app, "Tell us about you");

      yield* click(app, "a", "Account");
      const onAccount = yield* nextRun;
      yield* shows(app, "Signed in as sam@example.com");

      expect([onOnboarding, onMissing, onReturn, onAccount]).toStrictEqual([
        "started u-sam at /onboarding",
        "ended",
        "started u-sam at /onboarding",
        "ended",
      ]);
    }).pipe(Effect.scoped, within(services(signedIn))),
  );

  it.live("a client who lands on a missing page starts no watch until they open onboarding", () =>
    Effect.gen(function* () {
      const app = yield* openAt("/missing");
      yield* shows(app, notFound("/missing"));

      yield* click(app, "a", "Go to onboarding");
      const first = yield* nextRun;

      expect(first).toBe("started u-sam at /onboarding");
    }).pipe(Effect.scoped, within(services(signedIn))),
  );

  it.live("keeps running while signing out waits for its answer, and ends once the client is signed out", () =>
    Effect.gen(function* () {
      const answered = yield* Deferred.make<void>();

      yield* Effect.gen(function* () {
        const app = yield* openAt("/onboarding");
        const onOnboarding = yield* nextRun;

        yield* click(app, "button", "Sign Out");
        yield* shows(app, "Signing out...");
        yield* Deferred.succeed(answered, undefined);
        const onSignedOut = yield* nextRun;
        yield* shows(app, "Welcome to Pourover");

        expect({ onOnboarding, onSignedOut }).toStrictEqual({
          onOnboarding: "started u-sam at /onboarding",
          onSignedOut: "ended, sign-out answered: true",
        });
      }).pipe(Effect.scoped, within(services(signedIn, signedInAsSam, Option.some(answered))));
    }),
  );

  it.live("a watch refused for a lost session leads to the login page, and the signed-out app holds no watch", () =>
    Effect.gen(function* () {
      const app = yield* openAt("/onboarding");
      const started = yield* nextRun;
      const ended = yield* nextRun;
      yield* shows(app, "Sign In");
      const runs = yield* WatchRuns;
      const afterwards = yield* Queue.poll(runs);

      expect({ started, ended, afterwards, path: window.location.pathname }).toStrictEqual({
        started: "started u-sam at /onboarding",
        ended: "ended",
        afterwards: Option.none(),
        path: "/login",
      });
    }).pipe(
      Effect.scoped,
      within(
        services(signedIn, signedOut, Option.none(), () => Effect.succeed({ state: "not-started", next: ["profile"] })),
      ),
    ),
  );

  it.live("a click on the link to the page already shown adds no history entry", () =>
    Effect.gen(function* () {
      const app = yield* openAt("/onboarding");
      yield* shows(app, "Tell us about you");
      const before = window.history.length;

      yield* click(app, "a", "Account");
      yield* shows(app, "Signed in as sam@example.com");
      yield* click(app, "a", "Account");
      yield* click(app, "a", "Pourover");
      yield* shows(app, "Tell us about you");

      expect({ added: window.history.length - before, path: window.location.pathname }).toStrictEqual({
        added: 2,
        path: "/onboarding",
      });
    }).pipe(Effect.scoped, within(services(signedIn))),
  );

  it.live("a watch that sees the account deleted elsewhere lands on the deleted notice", () =>
    Effect.gen(function* () {
      const client = yield* ClientOnboardingApi.Client;
      yield* client.StartOnboarding({ userId: sam });

      const app = yield* openAt("/onboarding");
      yield* shows(app, "Tell us about you");

      yield* client.DeleteAccount({ userId: sam });
      yield* shows(app, "Your account has been deleted.");

      expect({
        home: String.includes("Welcome to Pourover")(app.textContent),
        onboarding: String.includes("Tell us about you")(app.textContent),
        path: window.location.pathname,
      }).toStrictEqual({ home: true, onboarding: false, path: "/" });
    }).pipe(Effect.scoped, within(services(signedIn))),
  );

  it.live("a display name typed but not saved is still in its field after the client visits the account page", () =>
    Effect.gen(function* () {
      const client = yield* ClientOnboardingApi.Client;
      yield* client.StartOnboarding({ userId: sam });

      const app = yield* openAt("/onboarding");
      yield* shows(app, "Tell us about you");

      const typed = yield* Effect.fromNullishOr(app.querySelector<HTMLInputElement>("#display-name"));

      yield* Effect.sync(() => {
        typed.value = "Sam Draft";
        typed.dispatchEvent(new Event("input", { bubbles: true }));
      });
      yield* click(app, "a", "Account");
      yield* shows(app, "Signed in as sam@example.com");
      yield* click(app, "a", "Pourover");
      yield* shows(app, "Tell us about you");

      const shown = yield* Effect.fromNullishOr(app.querySelector<HTMLInputElement>("#display-name"));

      expect(shown.value).toBe("Sam Draft");
    }).pipe(Effect.scoped, within(services(signedIn))),
  );

  it.live("returning to onboarding commits no screen from before the client left: loading shows first", () =>
    Effect.gen(function* () {
      const client = yield* ClientOnboardingApi.Client;
      yield* client.StartOnboarding({ userId: sam });

      const app = yield* openAt("/onboarding");
      yield* shows(app, "Tell us about you");
      yield* click(app, "a", "Account");
      yield* shows(app, "Signed in as sam@example.com");

      // Every microtask checkpoint after a DOM change, which comes before any paint, records what the app shows.
      const seen: globalThis.Array<string> = [];
      const returned = yield* Effect.forkScoped(shows(app, "Tell us about you", seen), { startImmediately: true });

      yield* click(app, "a", "Pourover");
      yield* Fiber.join(returned);

      const shownOnReturn = Array.map(seen, (text) =>
        String.includes("Tell us about you")(text)
          ? "profile"
          : String.includes("Loading your onboarding...")(text)
            ? "loading"
            : "other",
      );

      expect(Array.dedupeAdjacent(shownOnReturn)).toStrictEqual(["loading", "profile"]);
    }).pipe(Effect.scoped, within(services(signedIn))),
  );
});

const marker = "SecretTokenMarker42";

describe("a reset token in the address", () => {
  it.live.each([
    {
      path: `/reset-password?token=${marker}`,
      session: "signed out",
      shows: "Choose a new password",
      at: "/reset-password",
    },
    // A 404 keeps its search in the address: the app replaces only an address its landing redirects.
    {
      path: `/reset-password/%zz?token=${marker}`,
      session: "signed out",
      shows: notFound("/reset-password/%zz"),
      at: `/reset-password/%25zz?token=${marker}`,
    },
    {
      path: `/reset-password?token=${marker}`,
      session: "signed in",
      shows: "Signed in as sam@example.com",
      at: "/account",
    },
  ])("$path, $session, reaches no log line, console message, failure or title", (landing) =>
    Effect.gen(function* () {
      const lines: globalThis.Array<string> = [];

      const capture = Logger.map(Logger.formatLogFmt, (line) => {
        lines.push(line);
      });

      const consoles = Array.map(["log", "info", "warn", "error", "debug"] as const, (method) =>
        vi.spyOn(console, method).mockImplementation(() => {}),
      );

      yield* Effect.addFinalizer(() => Effect.sync(() => vi.restoreAllMocks()));

      const opened = yield* Effect.gen(function* () {
        const app = yield* openAt(landing.path);

        yield* shows(app, landing.shows);

        return { title: document.title, address: `${window.location.pathname}${window.location.search}` };
      }).pipe(
        Effect.scoped,
        within(services(landing.session === "signed in" ? signedIn : Effect.succeedNone)),
        Effect.provideService(References.CurrentLoggers, new Set([capture])),
        Effect.provideService(References.MinimumLogLevel, "All"),
        Effect.exit,
      );

      const printed = [
        ...lines,
        ...Array.flatMap(consoles, (spy) =>
          Array.map(spy.mock.calls, (call) => Array.join(Array.map(call, globalThis.String), " ")),
        ),
        Exit.match(opened, { onFailure: Cause.pretty, onSuccess: ({ title }) => title }),
      ];

      expect({
        opened: Exit.isSuccess(opened),
        address: Exit.match(opened, { onFailure: () => "", onSuccess: ({ address }) => address }),
        withMarker: Array.filter(printed, String.includes(marker)),
      }).toStrictEqual({ opened: true, address: landing.at, withMarker: [] });
    }),
  );
});
