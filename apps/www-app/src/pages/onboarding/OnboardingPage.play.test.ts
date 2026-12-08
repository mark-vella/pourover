import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as Component from "effect/ui/Component";
import * as BrowserHost from "effect/ui/html/BrowserHost";
import * as Html from "effect/ui/html/Html";
import * as HtmlLocator from "effect/ui/html/testing/HtmlLocator";
import * as HtmlPlay from "effect/ui/html/testing/HtmlPlay";
import type * as MessageLog from "effect/ui/MessageLog";
import * as Router from "effect/ui/Router";
import * as Locator from "effect/ui/testing/Locator";
import * as TestHost from "effect/ui/testing/TestHost";
import * as UiSchema from "effect/ui/UiSchema";

import * as InMemory from "@alchemy.run/domain/InMemory";
import { expect, it } from "@effect/vitest";

import { ApplicationRoute, LoggedInRoute, stopRemindersSearch } from "../../routes.ts";
import { Onboarding } from "../../service/Onboarding.ts";
import { clientOnInMemory, sam, signedInAsSam, signedInAt } from "../../testing/hostedOnboarding.ts";
import { OnboardingPageModel, Workflow } from "./model.ts";
import { OnboardingPage } from "./OnboardingPage.ts";

const { label, role } = HtmlLocator;

const atOnboarding = LoggedInRoute.Onboarding();

const atAccount = LoggedInRoute.Account();

/** The real onboarding model on a platform of its own, built for each test. */
const hosted = Layer.unwrap(
  Effect.sync(() =>
    Layer.effect(Onboarding, Onboarding.make).pipe(
      Layer.provideMerge(clientOnInMemory(signedInAsSam, InMemory.make({ now: () => signedInAt + 60_000 }))),
    ),
  ),
);

const atOnboardingRouter = Router.memory({ routes: ApplicationRoute, url: ApplicationRoute.print(atOnboarding) });

const ShellMessage = UiSchema.TaggedEnum({ ChangedRoute: { route: LoggedInRoute }, LeftOnboarding: {} });

type ShellMessage = typeof ShellMessage.Type;

const ShellModel = Schema.Struct({ route: LoggedInRoute, onboardingAt: Schema.NullOr(LoggedInRoute) });

type ShellModel = typeof ShellModel.Type;

const opened = (route: LoggedInRoute, onboardingAt: LoggedInRoute | null): ShellModel => ({
  route,
  onboardingAt: onboardingAt ?? (ApplicationRoute.guards.Onboarding(route) ? route : null),
});

/** The logged-in shell's part this test needs: the page bound when onboarding first opens, and placed only there. */
const Shell = Html.component({
  name: "Shell",
  props: Schema.Struct({ route: LoggedInRoute }),
  model: ShellModel,
  message: ShellMessage,
  restore: false,
  children: ($) => ({
    onboarding:
      $.model.onboardingAt !== null &&
      Component.child(OnboardingPage, {
        props: { initialRoute: $.model.onboardingAt, userId: sam },
        onEmit: {
          LostSession: (): ShellMessage => ShellMessage.LeftOnboarding(),
          DeletedAccount: (): ShellMessage => ShellMessage.LeftOnboarding(),
        },
      }),
  }),
}).make({
  init: ($) => opened($.props.route, null),
  update: ($, message) =>
    ShellMessage.match(message, {
      ChangedRoute: ({ route }) => opened(route, $.model.onboardingAt),
      LeftOnboarding: () => $.model,
    }),
  view: (h, { route }) =>
    h.div.children(ApplicationRoute.guards.Onboarding(route) ? h.children.onboarding() : h.p.children("Account page")),
  subscriptions: ({ model }) => [
    Router.subscription(LoggedInRoute, model.route, (route) => ShellMessage.ChangedRoute({ route })),
  ],
});

/**
 * Completes once the container shows `text`. From the start, every change the observer delivers records what the
 * container shows into `seen`, and the change that shows `text` is recorded before the wait completes.
 */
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

/** What the page showed after each of its updates: its screens, each run of one screen once. */
const pageScreens = (entries: ReadonlyArray<MessageLog.Entry>) =>
  Array.dedupeAdjacent(
    Array.flatMap(entries, (entry) =>
      Predicate.isTagged(entry, "Update") && Schema.is(OnboardingPageModel)(entry.model)
        ? [Workflow.guards.Loaded(entry.model.workflow) ? "loaded" : "loading"]
        : [],
    ),
  );

/** Each start and stop of the page's watch, in order. */
const watchRuns = (entries: ReadonlyArray<MessageLog.Entry>) =>
  Array.flatMap(entries, (entry) =>
    (Predicate.isTagged(entry, "SubscriptionStarted") || Predicate.isTagged(entry, "SubscriptionStopped")) &&
    entry.name === "WatchClientProgress"
      ? [entry._tag]
      : [],
  );

/** How many times the page asked to stop reminder emails. */
const stopsSent = (entries: ReadonlyArray<MessageLog.Entry>) =>
  Array.filter(
    entries,
    (entry) => Predicate.isTagged(entry, "CommandStarted") && String.endsWith("/StopReminders")(entry.name),
  ).length;

it.layer(Layer.mergeAll(hosted, atOnboardingRouter).pipe(Layer.provideMerge(TestHost.layer())), {
  buildPerTest: true,
})("onboarding page over the real onboarding model, in a Play", (test) => {
  test.effect("starts the workflow, saves a profile, and the watch moves the page to the terms", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(OnboardingPage, { initialRoute: atOnboarding, userId: sam });

      yield* play.expect(role("heading", { name: "Tell us about you" })).toExist();
      yield* play.type(label("Display name"), "Sam");
      yield* play.change(label("Country"), "MT");
      yield* play.submit(role("form"));
      yield* play.expect(role("heading", { name: "Accept the terms" })).toExist();
      yield* play.expect(role("button", { name: "I accept the terms" })).toHaveAttribute("aria-disabled", false);
    }),
  );

  test.effect("a step that moves the page to another screen focuses that screen's heading", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(OnboardingPage, { initialRoute: atOnboarding, userId: sam });

      yield* play.expect(role("heading", { name: "Tell us about you" })).toExist();
      yield* play.type(label("Display name"), "Sam");
      yield* play.change(label("Country"), "MT");
      yield* play.submit(role("form"));
      yield* play.expect(role("heading", { name: "Accept the terms" })).toBeFocused();
    }),
  );

  test.effect(
    "a signed-in Back to the home or login address, then the landing's onboarding address, keeps the screen and the watch",
    () =>
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(OnboardingPage, { initialRoute: atOnboarding, userId: sam });

        yield* play.expect(role("heading", { name: "Tell us about you" })).toExist();

        const router = yield* Router.Router;

        yield* Effect.forEach(
          [ApplicationRoute.Home(), atOnboarding, ApplicationRoute.Login(), atOnboarding],
          (route) => Effect.andThen(router.push(route), TestHost.settle),
          { concurrency: 1 },
        );

        yield* play.expect(role("heading", { name: "Tell us about you" })).toExist();

        const { log } = yield* TestHost.TestHost;

        expect({ screens: pageScreens(log.entries()), watch: watchRuns(log.entries()) }).toStrictEqual({
          screens: ["loaded"],
          watch: ["SubscriptionStarted"],
        });
      }),
  );

  test.effect.each([
    ["/login?stop-reminders", ApplicationRoute.Login({ search: stopRemindersSearch(true) })],
    ["/onboarding?stop-reminders", ApplicationRoute.Onboarding({ search: stopRemindersSearch(true) })],
  ] as const)("a signed-in visit to %s on the page stops reminder emails once", ([, route]) =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(OnboardingPage, { initialRoute: atOnboarding, userId: sam });

      yield* play.expect(role("heading", { name: "Tell us about you" })).toExist();

      const router = yield* Router.Router;

      yield* router.push(route);
      yield* play.expect(Locator.text("Reminder emails are off.")).toExist();

      const { log } = yield* TestHost.TestHost;

      expect(stopsSent(log.entries())).toBe(1);
    }),
  );
});

it.layer(Layer.mergeAll(hosted, atOnboardingRouter), { buildPerTest: true, excludeTestServices: true })(
  "onboarding page over the real onboarding model, in the browser host",
  (test) => {
    test.effect("returning to the page commits no screen from before it left: loading shows first", () =>
      Effect.gen(function* () {
        const container = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const element = document.createElement("div");
            document.body.append(element);

            return element;
          }),
          (element) => Effect.sync(() => element.remove()),
        );

        yield* BrowserHost.mountEffect(Shell, { route: atOnboarding }, container);
        yield* shows(container, "Tell us about you");

        const router = yield* Router.Router;

        yield* router.push(atAccount);
        yield* shows(container, "Account page");

        // Every microtask checkpoint after a DOM change, which comes before any paint, records what the page shows.
        const seen: globalThis.Array<string> = [];

        const returned = yield* Effect.forkScoped(shows(container, "Tell us about you", seen), {
          startImmediately: true,
        });

        yield* router.push(atOnboarding);
        yield* Fiber.join(returned);

        const shownOnReturn = Array.map(seen, (text) =>
          String.includes("Tell us about you")(text)
            ? "profile"
            : String.includes("Loading your onboarding...")(text)
              ? "loading"
              : "other",
        );

        expect(Array.dedupeAdjacent(shownOnReturn)).toStrictEqual(["loading", "profile"]);
      }).pipe(Effect.scoped),
    );
  },
);
