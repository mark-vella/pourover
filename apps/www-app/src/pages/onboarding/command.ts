import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as Command from "@effect/ui/Command";
import * as Component from "@effect/ui/Component";
import * as Html from "@effect/ui/html/Html";
import * as HtmlCommand from "@effect/ui/html/HtmlCommand";

import { ClientCommandId, makeClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";

import { Onboarding } from "../../service/Onboarding.ts";
import { OnboardingPageMessage } from "./message.ts";
import { Intent, Problem } from "./model.ts";
import { toProblem } from "./problem.ts";

export class StartOnboarding extends Command.Service<StartOnboarding>()(
  "@pourover/www-app/pages/onboarding/command/StartOnboarding",
  {
    args: { userId: UserId },
    success: Schema.Void,
    error: Problem,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const onboarding = yield* Onboarding;

      return ({ userId }) => onboarding.start({ userId }).pipe(Effect.asVoid, Effect.mapError(toProblem));
    }),
  );
}

/** A start whose success the page ignores, because the watch, not the reply, shows progress. */
export const startOnboarding = (userId: UserId) =>
  StartOnboarding.make({ userId }).pipe(
    Command.match({
      onSuccess: () => Component.noop,
      onFailure: (problem) => OnboardingPageMessage.FailedStartOnboarding({ problem }),
    }),
  );

export class SendStep extends Command.Service<SendStep>()("@pourover/www-app/pages/onboarding/command/SendStep", {
  args: { userId: UserId, intent: Intent, resend: Schema.Option(ClientCommandId) },
  success: OnboardingPageMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const onboarding = yield* Onboarding;

      return ({ userId, intent, resend }) =>
        Effect.gen(function* () {
          const commandId = yield* Option.match(resend, {
            onNone: () => makeClientCommandId(userId),
            onSome: Effect.succeed,
          });

          const sent = Intent.match(intent, {
            SaveProfile: ({ profile }) => onboarding.saveProfile({ userId, profile, commandId }),
            AcceptTerms: () => onboarding.acceptTerms({ userId, commandId }),
            Submit: () => onboarding.submit({ userId, commandId }),
          });

          return yield* sent.pipe(
            Effect.as(OnboardingPageMessage.SucceededStep()),
            Effect.mapError(toProblem),
            Effect.catch((problem) => Effect.succeed(OnboardingPageMessage.FailedStep({ intent, problem, commandId }))),
          );
        });
    }),
  );
}

export class StopReminders extends Command.Service<StopReminders>()(
  "@pourover/www-app/pages/onboarding/command/StopReminders",
  {
    args: { userId: UserId },
    success: OnboardingPageMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const onboarding = yield* Onboarding;

      return ({ userId }) =>
        onboarding.stopReminders({ userId }).pipe(
          Effect.mapBoth({
            onSuccess: (progress) => OnboardingPageMessage.SucceededStopReminders({ progress }),
            onFailure: toProblem,
          }),
          Effect.catch((problem) => Effect.succeed(OnboardingPageMessage.FailedStopReminders({ problem }))),
        );
    }),
  );
}

export const SCREEN_HEADING_ID = "onboarding-screen-heading";

/** The one `h1` each screen shows. */
export const ScreenHeading = Html.ref("OnboardingScreenHeading", "h1");

export const focusScreenHeading = () => HtmlCommand.Focus.make({ ref: ScreenHeading }).pipe(Command.asNoop);
