import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import { Program, Runtime } from "foldkit";

import * as InMemory from "@alchemy.run/domain/InMemory";
import { describe, expect, it, vi } from "@effect/vitest";

import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import type { Progress } from "@pourover/onboarding/Progress";
import type { Session } from "@pourover/onboarding/Session.middleware";

import { Flags } from "./flags.ts";
import { ApplicationBlock, layer } from "./index.ts";
import { AuthSession, type AuthSessionService } from "./service/AuthSession.ts";
import { Onboarding } from "./service/Onboarding.ts";
import { clientOnInMemory, sam, samActor, signedInAsSam, signedInAt, signedOut } from "./testing/hostedOnboarding.ts";

type OnboardingClient = typeof ClientOnboardingApi.Client.Service;

const needsProfile: Progress = { state: "in-progress", next: ["profile"] };

const unused = Effect.die("not used by this test");

const notFound = (path: string) => `The path "${path}" was not found.`;

const recordingClient = Effect.fnUntraced(function* (events: Queue.Queue<string>, session: Layer.Layer<Session>) {
  const platform = InMemory.make({ now: () => signedInAt + 60_000 });
  const context = yield* Layer.build(clientOnInMemory(session, platform));
  const client = Context.get(context, ClientOnboardingApi.Client);

  return {
    ...client,
    ClientProgress: {
      ...client.ClientProgress,
      watch: (key, options) =>
        client.ClientProgress.watch(key, options).pipe(
          Stream.onStart(Queue.offer(events, `started ${key}`)),
          Stream.ensuring(Queue.offer(events, "ended")),
        ),
    },
  } satisfies OnboardingClient;
});

const openAt = Effect.fnUntraced(function* (
  path: string,
  client: OnboardingClient,
  signOut: AuthSessionService["signOut"] = Effect.void,
) {
  const container = yield* Effect.acquireRelease(
    Effect.sync(() => {
      window.history.replaceState(null, "", path);
      const element = document.createElement("div");
      element.id = "app";
      document.body.append(element);

      return element;
    }),
    (element) =>
      Effect.sync(() => {
        element.remove();
        window.history.replaceState(null, "", "/");
      }),
  );

  const program = Program.make({
    block: ApplicationBlock,
    layer,
    Flags,
    container,
    routing: { onUrlRequest: ApplicationBlock.Message.ClickedLink, onUrlChange: ApplicationBlock.Message.ChangedUrl },
  });

  const services = Layer.mergeAll(
    Layer.succeed(AuthSession, {
      current: unused,
      signIn: () => unused,
      signUp: () => unused,
      sendMagicLink: () => unused,
      signOut,
      signedInEmail: Effect.succeedSome("sam@example.com"),
      requestPasswordReset: () => unused,
      resetPassword: () => unused,
      changePassword: () => unused,
    }),
    Layer.succeed(Onboarding, {
      start: () => Effect.succeed(needsProfile),
      saveProfile: () => unused,
      acceptTerms: () => unused,
      submit: () => unused,
      stopReminders: () => unused,
      deleteAccount: () => unused,
    }),
    Layer.succeed(ClientOnboardingApi.Client, client),
  );

  const flags = Effect.succeed(Flags.make({ maybeActor: Option.some(samActor) }));

  yield* Effect.acquireRelease(
    Effect.sync(() => Runtime.embed(program.provide(services), { flags })),
    (handle) => Effect.promise(() => handle.dispose()),
  );
});

const nextEvent = (events: Queue.Queue<string>) => Queue.take(events).pipe(Effect.timeout("2 seconds"));

const shows = (text: string) =>
  Effect.promise(() => vi.waitFor(() => expect(document.body.textContent).toContain(text)));

const click = (selector: string, text: string) =>
  Effect.flatMap(
    Effect.fromOption(
      Array.findFirst(
        Array.fromIterable(document.querySelectorAll<HTMLElement>(selector)),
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

// oxlint-disable-next-line no-restricted-properties -- the real Foldkit runtime exposes no signal that it has settled after a route change; a listed departure to replace (root AGENTS.md, "Waits in workerd, browser and deployed tests").
const settled = Effect.sleep("100 millis");

describe("progress watch", () => {
  it.live("runs only on the onboarding page: it ends when the visitor leaves and starts again on return", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<string>();

      const client = yield* recordingClient(events, signedInAsSam);
      yield* client.StartOnboarding(sam);

      yield* openAt("/onboarding", client);

      const onOnboarding = yield* nextEvent(events);
      yield* shows("Tell us about you");

      yield* browseTo("/missing");
      const onMissing = yield* nextEvent(events);
      yield* shows(notFound("/missing"));

      yield* click("a", "Go to onboarding");
      const onReturn = yield* nextEvent(events);
      yield* shows("Tell us about you");

      yield* click("a", "Account");
      const onAccount = yield* nextEvent(events);
      yield* shows("Signed in as sam@example.com");

      expect([onOnboarding, onMissing, onReturn, onAccount]).toStrictEqual([
        "started u-sam",
        "ended",
        "started u-sam",
        "ended",
      ]);
    }),
  );

  it.live("a signed-in visitor who lands on a missing page starts no watch until they open onboarding", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<string>();

      const client = yield* recordingClient(events, signedInAsSam);

      yield* openAt("/missing", client);

      yield* shows(notFound("/missing"));
      yield* settled;
      const beforeOnboarding = yield* Queue.poll(events);

      yield* click("a", "Go to onboarding");
      const onOnboarding = yield* nextEvent(events);

      expect({ beforeOnboarding, onOnboarding }).toStrictEqual({
        beforeOnboarding: Option.none(),
        onOnboarding: "started u-sam",
      });
    }),
  );

  it.live("keeps running while signing out waits for its answer, and ends once the visitor is signed out", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<string>();
      const answered = yield* Deferred.make<void>();

      const client = yield* recordingClient(events, signedInAsSam);

      yield* openAt("/onboarding", client, Deferred.await(answered));

      const onOnboarding = yield* nextEvent(events);

      yield* click("button", "Sign Out");
      yield* shows("Signing out...");
      yield* settled;
      const whileSigningOut = yield* Queue.poll(events);

      yield* Deferred.succeed(answered, undefined);
      const onSignedOut = yield* nextEvent(events);
      yield* shows("Welcome to Pourover");

      expect({ onOnboarding, whileSigningOut, onSignedOut }).toStrictEqual({
        onOnboarding: "started u-sam",
        whileSigningOut: Option.none(),
        onSignedOut: "ended",
      });
    }),
  );

  it.live("a watch refused for a lost session leads to the login page and does not start again", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<string>();

      const client = yield* recordingClient(events, signedOut);

      yield* openAt("/onboarding", client);

      const started = yield* nextEvent(events);
      const ended = yield* nextEvent(events);
      yield* shows("Sign In");
      yield* settled;
      const afterwards = yield* Queue.poll(events);

      expect({ started, ended, afterwards, path: window.location.pathname }).toStrictEqual({
        started: "started u-sam",
        ended: "ended",
        afterwards: Option.none(),
        path: "/login",
      });
    }),
  );

  it.live("a watch that sees the account deleted elsewhere lands on the deleted notice", () =>
    Effect.gen(function* () {
      const events = yield* Queue.unbounded<string>();

      const client = yield* recordingClient(events, signedInAsSam);
      yield* client.StartOnboarding(sam);

      yield* openAt("/onboarding", client);
      yield* shows("Tell us about you");

      yield* client.DeleteAccount(sam, {});
      yield* shows("Your account has been deleted.");

      expect({
        home: String.includes("Welcome to Pourover")(document.body.textContent),
        onboarding: String.includes("Tell us about you")(document.body.textContent),
        path: window.location.pathname,
      }).toStrictEqual({ home: true, onboarding: false, path: "/" });
    }),
  );
});
