import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";

import { Actor } from "@pourover/auth/Identity";
import { UserId } from "@pourover/onboarding/UserId";
import { Button } from "@pourover/ui-www/Button";

import { NotFound } from "./components/NotFound.ts";
import { AccountPage } from "./pages/account/AccountPage.ts";
import { OnboardingPage } from "./pages/onboarding/OnboardingPage.ts";
import { ApplicationRoute, LoggedInRoute, notFoundPath } from "./routes.ts";
import { AuthSession } from "./service/AuthSession.ts";
import { Onboarding, type OnboardingService } from "./service/Onboarding.ts";

/**
 * The route the shell shows, the address the Router held when the shell last took a route from it, which each page is
 * first placed with, and who is signed in.
 */
const LoggedInProps = Schema.Struct({ route: LoggedInRoute, address: ApplicationRoute, actor: Actor });

const Logout = UiSchema.TaggedEnum({
  Idle: {},
  SigningOut: {},
  Failed: {},
});

type Logout = typeof Logout.Type;

/**
 * The sign-out, and the address each page was first placed with, or `null` while it has not been shown. A page starts
 * the first time its address is set and keeps it, so its props stay as it started.
 */
const LoggedInModel = Schema.Struct({
  logout: Logout,
  onboardingAt: Schema.NullOr(ApplicationRoute),
  accountAt: Schema.NullOr(ApplicationRoute),
});

type LoggedInModel = typeof LoggedInModel.Type;

const LoggedInMessage = UiSchema.TaggedEnum({
  ClickedLogout: {},
  SucceededSignOut: {},
  FailedSignOut: {},
  FailedStartOnboarding: {},
  LostSessionOnboardingPage: {},
  DeletedAccountOnboardingPage: {},
  LostSessionAccountPage: {},
  DeletedAccountAccountPage: {},
  ChangedRoute: { route: LoggedInRoute, address: ApplicationRoute },
});

type LoggedInMessage = typeof LoggedInMessage.Type;

const LoggedInEvents = UiSchema.TaggedEnum({
  SignedOut: {},
  LostSession: {},
  DeletedAccount: {},
});

type LoggedInEvents = typeof LoggedInEvents.Type;

class SignOut extends Command.Service<SignOut>()("@pourover/www-app/LoggedIn/SignOut", {
  success: LoggedInMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const authSession = yield* AuthSession;

      return () =>
        authSession.signOut.pipe(
          Effect.as(LoggedInMessage.SucceededSignOut()),
          Effect.catchTag("AuthenticationUnavailable", () => Effect.succeed(LoggedInMessage.FailedSignOut())),
        );
    }),
  );
}

type StartFailure = Effect.Error<ReturnType<OnboardingService["start"]>>;

/**
 * Starts or resumes the workflow for a client who lands on a page other than onboarding, as the onboarding page does
 * when it is first placed; a repeated start records nothing. Only a lost session is told, so the shell can leave;
 * every other failure is logged and dropped, because the onboarding page starts again and shows it.
 */
class StartOnboarding extends Command.Service<StartOnboarding>()("@pourover/www-app/LoggedIn/StartOnboarding", {
  args: { userId: UserId },
  success: Schema.Union([LoggedInMessage, Component.Noop]),
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const onboarding = yield* Onboarding;

      return ({ userId }) => {
        const dropped = (log: (message: string) => Effect.Effect<void>) => (error: StartFailure) =>
          log("Onboarding start failed").pipe(
            Effect.annotateLogs({ userId, error: error._tag }),
            Effect.as(Component.noop),
          );

        return onboarding.start({ userId }).pipe(
          Effect.as(Component.noop),
          Effect.catchTags({
            Unauthorized: () => Effect.succeed(LoggedInMessage.FailedStartOnboarding()),
            OnboardingForbidden: dropped(Effect.logError),
            AuthenticationUnavailable: dropped(Effect.logWarning),
            OnboardingUnavailable: dropped(Effect.logWarning),
          }),
        );
      };
    }),
  );
}

const signOutLabel = (logout: Logout): string =>
  Logout.match(logout, { Idle: () => "Sign Out", SigningOut: () => "Signing out...", Failed: () => "Sign Out" });

type H = Html.H<LoggedInMessage>;

const SignOutFailure = (h: H, logout: Logout) =>
  Logout.guards.Failed(logout)
    ? h.div
        .attr("role", "alert")
        .class(
          "max-w-4xl mx-auto mt-4 p-3 border rounded-lg text-sm bg-red-50 border-red-200 text-red-700 flex justify-between items-center",
        )
        .children(
          h.p.children("We could not confirm that you signed out. You may still be signed in."),
          h.button
            .attr("type", "button")
            .on("click", LoggedInMessage.ClickedLogout())
            .class("font-medium underline cursor-pointer")
            .children("Try again"),
        )
    : null;

/** The model with the page `route` shows first placed at `address`, unless that page was placed before. */
const opened = (model: LoggedInModel, route: LoggedInRoute, address: ApplicationRoute): LoggedInModel => ({
  ...model,
  onboardingAt: model.onboardingAt ?? (LoggedInRoute.guards.Onboarding(route) ? address : null),
  accountAt: model.accountAt ?? (LoggedInRoute.guards.Account(route) ? address : null),
});

const navLinkClass = "hover:bg-blue-700 font-medium px-3 py-1 rounded transition";

const Navigation = (h: H, logout: Logout) =>
  h.nav.class("bg-blue-600 text-white p-4").children(
    h.div.class("max-w-4xl mx-auto flex justify-between items-center").children(
      h.a.attr("href", ApplicationRoute.Onboarding.href()).class(navLinkClass).children("Pourover"),
      h.div.class("flex items-center gap-2").children(
        h.a.attr("href", ApplicationRoute.Account.href()).class(navLinkClass).children("Account"),
        Button(h, { isDisabled: Logout.guards.SigningOut(logout), onClick: LoggedInMessage.ClickedLogout() })
          .class("px-4 py-1 bg-blue-700 rounded font-medium hover:bg-blue-800 transition cursor-pointer")
          .children(signOutLabel(logout)),
      ),
    ),
  );

/**
 * The signed-in shell: the navigation with sign-out, and the onboarding and account pages. Each page is a bound child,
 * kept while the client is on the other, and bound the first time its route is shown, so it starts then and not with
 * the shell; signing out or a lost session ends both.
 */
const LoggedInNoDeps = Html.component({
  name: "LoggedIn",
  props: LoggedInProps,
  model: LoggedInModel,
  message: LoggedInMessage,
  events: LoggedInEvents,
  restore: false,
  children: ($) => {
    const userId = UserId.make($.props.actor.userId);

    return {
      onboarding:
        $.model.onboardingAt !== null &&
        Component.child(OnboardingPage, {
          props: { initialRoute: $.model.onboardingAt, userId },
          onEmit: {
            LostSession: (): LoggedInMessage => LoggedInMessage.LostSessionOnboardingPage(),
            DeletedAccount: (): LoggedInMessage => LoggedInMessage.DeletedAccountOnboardingPage(),
          },
        }),
      account:
        $.model.accountAt !== null &&
        Component.child(AccountPage, {
          props: { initialRoute: $.model.accountAt, userId },
          onEmit: {
            LostSession: (): LoggedInMessage => LoggedInMessage.LostSessionAccountPage(),
            DeletedAccount: (): LoggedInMessage => LoggedInMessage.DeletedAccountAccountPage(),
          },
        }),
    };
  },
}).make({
  // A sign-in starts or resumes the workflow, whichever page it lands on; the onboarding page starts its own.
  init: ($) => {
    const model = opened(
      { logout: Logout.Idle(), onboardingAt: null, accountAt: null },
      $.props.route,
      $.props.address,
    );

    return ApplicationRoute.guards.Onboarding($.props.route)
      ? model
      : $.set(model).run(StartOnboarding.make({ userId: UserId.make($.props.actor.userId) }));
  },
  // Delivered before the shell renders the new route, so the page it shows is bound by then.
  onPropsChange: ({ route, address }) => LoggedInMessage.ChangedRoute({ route, address }),
  update: ($, message) =>
    LoggedInMessage.match(message, {
      ChangedRoute: ({ route, address }) => opened($.model, route, address),
      ClickedLogout: () =>
        Logout.guards.SigningOut($.model.logout)
          ? $.model
          : $.set({ ...$.model, logout: Logout.SigningOut() }).run(SignOut.make()),
      SucceededSignOut: () => $.emit(LoggedInEvents.SignedOut()),
      FailedSignOut: () => ({ ...$.model, logout: Logout.Failed() }),
      FailedStartOnboarding: () => $.emit(LoggedInEvents.LostSession()),
      LostSessionOnboardingPage: () => $.emit(LoggedInEvents.LostSession()),
      DeletedAccountOnboardingPage: () => $.emit(LoggedInEvents.DeletedAccount()),
      LostSessionAccountPage: () => $.emit(LoggedInEvents.LostSession()),
      DeletedAccountAccountPage: () => $.emit(LoggedInEvents.DeletedAccount()),
    }),
  view: (h, model) => {
    const { route } = h.props;

    return h.div.class("min-h-screen").children(
      Navigation(h, model.logout),
      SignOutFailure(h, model.logout),
      h.main.class("py-8").children(
        LoggedInRoute.match(route, {
          Onboarding: () => h.children.onboarding(),
          Account: () => h.children.account(),
          NotFound: (notFound) =>
            NotFound(h, {
              path: notFoundPath(notFound),
              backHref: ApplicationRoute.Onboarding.href(),
              backText: "Go to onboarding",
            }),
        }),
      ),
    );
  },
});

export const LoggedIn = LoggedInNoDeps.pipe(Component.provide([SignOut.layer, StartOnboarding.layer]));
