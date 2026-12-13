import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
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

import * as Routes from "../../routes.ts";
import { Onboarding } from "../../service/Onboarding.ts";
import * as HostedOnboarding from "../../testing/hostedOnboarding.ts";
import { OnboardingPageModel, Workflow } from "./model.ts";
import { OnboardingPage } from "./OnboardingPage.ts";

const { label, role } = HtmlLocator;

const atOnboarding = Routes.LoggedInRoute.Onboarding();

const atAccount = Routes.LoggedInRoute.Account();

const hosted = Effect.sync(() =>
  Layer.effect(Onboarding, Onboarding.make).pipe(
    Layer.provideMerge(
      HostedOnboarding.clientOnInMemory(
        HostedOnboarding.signedInAsSam,
        InMemory.make({ now: () => HostedOnboarding.signedInAt + 60_000 }),
      ),
    ),
  ),
).pipe(Layer.unwrap);

const atOnboardingRouter = Router.memory({
  routes: Routes.ApplicationRoute,
  url: Routes.ApplicationRoute.print(atOnboarding),
});

type ShellMessage = typeof ShellMessage.Type;

const ShellMessage = UiSchema.TaggedEnum({ ChangedRoute: { route: Routes.LoggedInRoute }, LeftOnboarding: {} });

type ShellModel = typeof ShellModel.Type;

const ShellModel = Schema.Struct({
  route: Routes.LoggedInRoute,
  maybeOnboardingAt: Schema.Option(Routes.LoggedInRoute),
});

const opened = (route: Routes.LoggedInRoute, maybeOnboardingAt: Option.Option<Routes.LoggedInRoute>): ShellModel => ({
  route,
  maybeOnboardingAt: Option.orElse(maybeOnboardingAt, () =>
    Routes.ApplicationRoute.guards.Onboarding(route) ? Option.some(route) : Option.none(),
  ),
});

const Shell = Html.component({
  name: "Shell",
  props: Schema.Struct({ route: Routes.LoggedInRoute }),
  model: ShellModel,
  message: ShellMessage,
  restore: false,
  children: ($) => ({
    onboarding:
      Option.isSome($.model.maybeOnboardingAt) &&
      Component.child(OnboardingPage, {
        props: { initialRoute: $.model.maybeOnboardingAt.value, userId: HostedOnboarding.sam },
        onEmit: {
          LostSession: () => ShellMessage.LeftOnboarding(),
          DeletedAccount: () => ShellMessage.LeftOnboarding(),
        },
      }),
  }),
}).make({
  init: ($) => opened($.props.route, Option.none()),
  update: ($, message) =>
    ShellMessage.match(message, {
      ChangedRoute: (changed) => opened(changed.route, $.model.maybeOnboardingAt),
      LeftOnboarding: () => $.model,
    }),
  view: (h, model) =>
    h.div.children(
      Routes.ApplicationRoute.guards.Onboarding(model.route) ? h.children.onboarding() : h.p.children("Account page"),
    ),
  subscriptions: (ctx) => [
    Router.subscription(Routes.LoggedInRoute, ctx.model.route, (route) => ShellMessage.ChangedRoute({ route })),
  ],
});

const shows = (container: Element, text: string, seen: globalThis.Array<string> = []) =>
  Effect.callback<void>((resume) => {
    const isShown = () => Function.pipe(container.textContent, String.includes(text));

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

type LogEntries = ReadonlyArray<MessageLog.Entry>;

const isOnboardingPageModel = Schema.is(OnboardingPageModel);

const pageScreens = (entries: LogEntries) =>
  Array.dedupeAdjacent(
    Array.flatMap(entries, (entry) => {
      if (Predicate.isTagged(entry, "Update") && isOnboardingPageModel(entry.model)) {
        return [Workflow.guards.Loaded(entry.model.workflow) ? "loaded" : "loading"];
      }

      return [];
    }),
  );

const watchRuns = (entries: LogEntries) =>
  Array.flatMap(entries, (entry) =>
    (Predicate.isTagged(entry, "SubscriptionStarted") || Predicate.isTagged(entry, "SubscriptionStopped")) &&
    entry.name === "WatchClientProgress"
      ? [entry._tag]
      : [],
  );

const stopsSent = (entries: LogEntries) =>
  Array.filter(
    entries,
    (entry) =>
      Predicate.isTagged(entry, "CommandStarted") && Function.pipe(entry.name, String.endsWith("/StopReminders")),
  ).length;

it.layer(Layer.mergeAll(hosted, atOnboardingRouter).pipe(Layer.provideMerge(TestHost.layer())), {
  buildPerTest: true,
})("onboarding page over the real onboarding model, in a Play", (test) => {
  test.effect("starts the workflow, saves a profile, and the watch moves the page to the terms", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(OnboardingPage, { initialRoute: atOnboarding, userId: HostedOnboarding.sam });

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
      const play = yield* HtmlPlay.make(OnboardingPage, { initialRoute: atOnboarding, userId: HostedOnboarding.sam });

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
        const play = yield* HtmlPlay.make(OnboardingPage, {
          initialRoute: atOnboarding,
          userId: HostedOnboarding.sam,
        });

        yield* play.expect(role("heading", { name: "Tell us about you" })).toExist();

        const router = yield* Router.Router;

        yield* Effect.forEach(
          [Routes.ApplicationRoute.Home(), atOnboarding, Routes.ApplicationRoute.Login(), atOnboarding],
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
    ["/login?stop-reminders", Routes.ApplicationRoute.Login({ search: Routes.stopRemindersSearch(true) })],
    ["/onboarding?stop-reminders", Routes.ApplicationRoute.Onboarding({ search: Routes.stopRemindersSearch(true) })],
  ] as const)("a signed-in visit to %s on the page stops reminder emails once", ([, route]) =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(OnboardingPage, { initialRoute: atOnboarding, userId: HostedOnboarding.sam });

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

        const shownOnReturn = Array.map(seen, (text) => {
          if (Function.pipe(text, String.includes("Tell us about you"))) {
            return "profile";
          }

          if (Function.pipe(text, String.includes("Loading your onboarding..."))) {
            return "loading";
          }

          return "other";
        });

        expect(Array.dedupeAdjacent(shownOnReturn)).toStrictEqual(["loading", "profile"]);
      }).pipe(Effect.scoped),
    );
  },
);
