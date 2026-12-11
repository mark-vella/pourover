import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";

import { ClientCommandId, makeClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";

import { Onboarding } from "../../service/Onboarding.ts";
import { OnboardingPageMessage } from "./message.ts";
import { Intent, Problem } from "./model.ts";
import { toProblem } from "./problem.ts";

/** Command that starts or resumes the client's onboarding workflow. */
export class StartOnboarding extends Command.Service<StartOnboarding>()(
  "@pourover/www-app/pages/onboarding/command/StartOnboarding",
  {
    args: { userId: UserId },
    success: Schema.Void,
    error: Problem,
  },
) {
  /** Layer that wires `StartOnboarding` to `Onboarding`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const onboarding = yield* Onboarding;

      return (args) => onboarding.start({ userId: args.userId }).pipe(Effect.asVoid, Effect.mapError(toProblem));
    }),
  );
}

/** Creates a start command whose success is ignored because the live watch delivers progress. */
export const startOnboarding = (userId: UserId) =>
  StartOnboarding.make({ userId }).pipe(
    Command.match({
      onSuccess: () => Component.noop,
      onFailure: (problem) => OnboardingPageMessage.FailedStartOnboarding({ problem }),
    }),
  );

/** Command that sends or resends an onboarding step under a client-owned command id. */
export class SendStep extends Command.Service<SendStep>()("@pourover/www-app/pages/onboarding/command/SendStep", {
  args: { userId: UserId, intent: Intent, resend: Schema.Option(ClientCommandId) },
  success: OnboardingPageMessage,
}) {
  /** Layer that wires `SendStep` to `Onboarding`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const onboarding = yield* Onboarding;

      return (args) =>
        Effect.gen(function* () {
          const commandId = yield* Option.match(args.resend, {
            onNone: () => makeClientCommandId(args.userId),
            onSome: Effect.succeed,
          });

          const sent = Intent.match(args.intent, {
            SaveProfile: (save) => onboarding.saveProfile({ userId: args.userId, profile: save.profile, commandId }),
            AcceptTerms: () => onboarding.acceptTerms({ userId: args.userId, commandId }),
            Submit: () => onboarding.submit({ userId: args.userId, commandId }),
          });

          return yield* sent.pipe(
            Effect.as(OnboardingPageMessage.SucceededStep()),
            Effect.mapError(toProblem),
            Effect.catch((problem) =>
              Effect.succeed(OnboardingPageMessage.FailedStep({ intent: args.intent, problem, commandId })),
            ),
          );
        });
    }),
  );
}

/** Command that turns off onboarding reminder emails for the signed-in client. */
export class StopReminders extends Command.Service<StopReminders>()(
  "@pourover/www-app/pages/onboarding/command/StopReminders",
  {
    args: { userId: UserId },
    success: OnboardingPageMessage,
  },
) {
  /** Layer that wires `StopReminders` to `Onboarding`. */
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const onboarding = yield* Onboarding;

      return (args) =>
        onboarding.stopReminders({ userId: args.userId }).pipe(
          Effect.mapBoth({
            onSuccess: (progress) => OnboardingPageMessage.SucceededStopReminders({ progress }),
            onFailure: toProblem,
          }),
          Effect.catch((problem) => Effect.succeed(OnboardingPageMessage.FailedStopReminders({ problem }))),
        );
    }),
  );
}

/** DOM element id applied to the active onboarding screen's focusable `h1`. */
export const SCREEN_HEADING_ID = "onboarding-screen-heading";

/** Element ref for the active onboarding screen's `h1` heading. */
export const ScreenHeading = Html.ref("OnboardingScreenHeading", "h1");

/** Creates a focus command targeting the active onboarding screen heading. */
export const focusScreenHeading = () => HtmlCommand.Focus.make({ ref: ScreenHeading }).pipe(Command.asNoop);
