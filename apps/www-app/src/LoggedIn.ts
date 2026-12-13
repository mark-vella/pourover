import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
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
import * as Routes from "./routes.ts";
import { AuthSession } from "./service/AuthSession.ts";
import { Onboarding, type OnboardingService } from "./service/Onboarding.ts";

const LoggedInProps = Schema.Struct({
  route: Routes.LoggedInRoute,
  address: Routes.ApplicationRoute,
  actor: Actor,
});

type Logout = typeof Logout.Type;

const Logout = UiSchema.TaggedEnum({
  Idle: {},
  SigningOut: {},
  Failed: {},
});

// Each page keeps the address it was first placed with so its props stay stable while the other page is shown.
type LoggedInModel = typeof LoggedInModel.Type;

const LoggedInModel = Schema.Struct({
  logout: Logout,
  maybeOnboardingAt: Schema.Option(Routes.ApplicationRoute),
  maybeAccountAt: Schema.Option(Routes.ApplicationRoute),
});

type LoggedInMessage = typeof LoggedInMessage.Type;

const LoggedInMessage = UiSchema.TaggedEnum({
  ClickedLogout: {},
  SucceededSignOut: {},
  FailedSignOut: {},
  FailedStartOnboarding: {},
  LostSessionOnboardingPage: {},
  DeletedAccountOnboardingPage: {},
  LostSessionAccountPage: {},
  DeletedAccountAccountPage: {},
  ChangedRoute: { route: Routes.LoggedInRoute, address: Routes.ApplicationRoute },
});

type LoggedInEvents = typeof LoggedInEvents.Type;

const LoggedInEvents = UiSchema.TaggedEnum({
  SignedOut: {},
  LostSession: {},
  DeletedAccount: {},
});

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

// Starts or resumes the workflow when landing off the onboarding route; non-session failures are logged and dropped
// because the onboarding page starts again and renders them when opened.
class StartOnboarding extends Command.Service<StartOnboarding>()("@pourover/www-app/LoggedIn/StartOnboarding", {
  args: { userId: UserId },
  success: Schema.Union([LoggedInMessage, Component.Noop]),
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const onboarding = yield* Onboarding;

      return (args) => {
        const dropped = (log: (message: string) => Effect.Effect<void>) => (error: StartFailure) =>
          log("Onboarding start failed").pipe(
            Effect.annotateLogs({ userId: args.userId, error: error._tag }),
            Effect.as(Component.noop),
          );

        return onboarding.start({ userId: args.userId }).pipe(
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

const opened = (
  model: LoggedInModel,
  next: { readonly route: Routes.LoggedInRoute; readonly address: Routes.ApplicationRoute },
): LoggedInModel => ({
  ...model,
  maybeOnboardingAt: Option.orElse(model.maybeOnboardingAt, () =>
    Routes.LoggedInRoute.guards.Onboarding(next.route) ? Option.some(next.address) : Option.none(),
  ),
  maybeAccountAt: Option.orElse(model.maybeAccountAt, () =>
    Routes.LoggedInRoute.guards.Account(next.route) ? Option.some(next.address) : Option.none(),
  ),
});

const navLinkClass = "hover:bg-blue-700 font-medium px-3 py-1 rounded transition";

const Navigation = (h: H, logout: Logout) =>
  h.nav.class("bg-blue-600 text-white p-4").children(
    h.div.class("max-w-4xl mx-auto flex justify-between items-center").children(
      h.a.attr("href", Routes.ApplicationRoute.Onboarding.href()).class(navLinkClass).children("Pourover"),
      h.div.class("flex items-center gap-2").children(
        h.a.attr("href", Routes.ApplicationRoute.Account.href()).class(navLinkClass).children("Account"),
        Button(h, { isDisabled: Logout.guards.SigningOut(logout), onClick: LoggedInMessage.ClickedLogout() })
          .class("px-4 py-1 bg-blue-700 rounded font-medium hover:bg-blue-800 transition cursor-pointer")
          .children(signOutLabel(logout)),
      ),
    ),
  );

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
        Option.isSome($.model.maybeOnboardingAt) &&
        Component.child(OnboardingPage, {
          props: { initialRoute: $.model.maybeOnboardingAt.value, userId },
          onEmit: {
            LostSession: (): LoggedInMessage => LoggedInMessage.LostSessionOnboardingPage(),
            DeletedAccount: (): LoggedInMessage => LoggedInMessage.DeletedAccountOnboardingPage(),
          },
        }),
      account:
        Option.isSome($.model.maybeAccountAt) &&
        Component.child(AccountPage, {
          props: { initialRoute: $.model.maybeAccountAt.value, userId },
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
      { logout: Logout.Idle(), maybeOnboardingAt: Option.none(), maybeAccountAt: Option.none() },
      { route: $.props.route, address: $.props.address },
    );

    return Routes.ApplicationRoute.guards.Onboarding($.props.route)
      ? model
      : $.set(model).run(StartOnboarding.make({ userId: UserId.make($.props.actor.userId) }));
  },
  // Delivered before the shell renders the new route, so the page it shows is bound by then.
  onPropsChange: (props) => LoggedInMessage.ChangedRoute({ route: props.route, address: props.address }),
  update: ($, message) =>
    LoggedInMessage.match(message, {
      ChangedRoute: (changed) => opened($.model, { route: changed.route, address: changed.address }),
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
        Routes.LoggedInRoute.match(route, {
          Onboarding: () => h.children.onboarding(),
          Account: () => h.children.account(),
          NotFound: (notFound) =>
            NotFound(h, {
              path: Routes.notFoundPath(notFound),
              backHref: Routes.ApplicationRoute.Onboarding.href(),
              backText: "Go to onboarding",
            }),
        }),
      ),
    );
  },
});

/**
 * Component that hosts the signed-in shell with navigation, sign-out, and lazily bound onboarding and account pages
 * kept alive while the client switches between them.
 */
export const LoggedIn = LoggedInNoDeps.pipe(Component.provide([SignOut.layer, StartOnboarding.layer]));
