import * as Schema from "effect/Schema";

import * as Component from "@effect/ui/Component";
import * as Html from "@effect/ui/html/Html";
import * as Router from "@effect/ui/Router";
import * as Subscription from "@effect/ui/Subscription";

import { UserId } from "@pourover/onboarding/UserId";

import { ApplicationRoute, carriesStopReminders, signedInRoute } from "../../routes.ts";
import { SendStep, StartOnboarding, StopReminders, startOnboarding } from "./command.ts";
import { OnboardingPageEvents, OnboardingPageMessage } from "./message.ts";
import { OnboardingPageModel, Workflow, initModel } from "./model.ts";
import { requestStop, update } from "./update.ts";
import { view } from "./view.ts";
import { watchClientProgress } from "./watchClientProgress.ts";

/**
 * The address the page is first placed at, as the Router holds it, and whose workflow it shows. Later addresses reach the
 * page through its own Router Subscription. The page holds each address as `signedInRoute` reads it.
 */
const OnboardingPageProps = Schema.Struct({ initialRoute: ApplicationRoute, userId: UserId });

/** `/onboarding`: the client's workflow as its `ClientProgress` View shows it, and the steps that move it. */
export const OnboardingPageNoDeps = Html.component({
  name: "OnboardingPage",
  props: OnboardingPageProps,
  model: OnboardingPageModel,
  message: OnboardingPageMessage,
  events: OnboardingPageEvents,
  restore: false,
}).make({
  // The first placement starts or resumes the workflow; a repeated start records nothing.
  init: ($) => {
    const { userId, initialRoute } = $.props;
    const model = initModel(userId, signedInRoute(initialRoute));

    if (!carriesStopReminders(model.route)) {
      return $.set(model).run(startOnboarding(userId));
    }

    const stop = requestStop(model);

    return $.set(stop.model).run(startOnboarding(userId), ...stop.commands);
  },
  update,
  view,
  subscriptions: ({ model, props }) => [
    Router.subscription(ApplicationRoute, props.initialRoute, (route) =>
      OnboardingPageMessage.ChangedRoute({ route: signedInRoute(route) }),
    ),
    ApplicationRoute.guards.Onboarding(model.route) &&
      !Workflow.guards.Failed(model.workflow) &&
      Subscription.make("WatchClientProgress", model.userId, watchClientProgress),
  ],
});

export const OnboardingPage = OnboardingPageNoDeps.pipe(
  Component.provide([StartOnboarding.layer, SendStep.layer, StopReminders.layer]),
);
