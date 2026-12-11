import * as Schema from "effect/Schema";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as Router from "effect/ui/Router";
import * as Subscription from "effect/ui/Subscription";

import { UserId } from "@pourover/onboarding/UserId";

import * as Routes from "../../routes.ts";
import * as OnboardingCommand from "./command.ts";
import { OnboardingPageEvents, OnboardingPageMessage } from "./message.ts";
import * as Model from "./model.ts";
import { requestStop, update } from "./update.ts";
import { view } from "./view.ts";
import { watchClientProgress } from "./watchClientProgress.ts";

/** Component that renders the onboarding workflow page without wired command layers, for tests. */
export const OnboardingPageNoDeps = Html.component({
  name: "OnboardingPage",
  props: Schema.Struct({ initialRoute: Routes.ApplicationRoute, userId: UserId }),
  model: Model.OnboardingPageModel,
  message: OnboardingPageMessage,
  events: OnboardingPageEvents,
  restore: false,
}).make({
  // The first placement starts or resumes the workflow; a repeated start records nothing.
  init: ($) => {
    const { userId, initialRoute } = $.props;
    const model = Model.initModel(userId, Routes.signedInRoute(initialRoute));

    if (!Routes.carriesStopReminders(model.route)) {
      return $.set(model).run(OnboardingCommand.startOnboarding(userId));
    }

    const stop = requestStop(model);

    return $.set(stop.model).run(OnboardingCommand.startOnboarding(userId), ...stop.commands);
  },
  update,
  view,
  subscriptions: (ctx) => [
    Router.subscription(Routes.ApplicationRoute, ctx.props.initialRoute, (route) =>
      OnboardingPageMessage.ChangedRoute({ route: Routes.signedInRoute(route) }),
    ),
    Routes.ApplicationRoute.guards.Onboarding(ctx.model.route) &&
      !Model.Workflow.guards.Failed(ctx.model.workflow) &&
      Subscription.make("WatchClientProgress", ctx.model.userId, watchClientProgress),
  ],
});

/** Component that renders `/onboarding` with all onboarding command layers provided. */
export const OnboardingPage = OnboardingPageNoDeps.pipe(
  Component.provide([
    OnboardingCommand.StartOnboarding.layer,
    OnboardingCommand.SendStep.layer,
    OnboardingCommand.StopReminders.layer,
  ]),
);
