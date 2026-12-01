import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Dom } from "foldkit";

import { ClientCommandId, makeClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";

import { Onboarding } from "../../../../service/Onboarding.ts";
import { OnboardingBlock } from "./block.ts";
import { Message } from "./message.ts";
import { Intent } from "./model.ts";
import { toProblem } from "./problem.ts";

export const StartOnboarding = OnboardingBlock.makeCommand("StartOnboarding", {
  args: { userId: UserId },
  messages: [Message.SucceededStartOnboarding, Message.FailedStartOnboarding],
  handler: function* () {
    const onboarding = yield* Onboarding;

    return ({ userId }) =>
      onboarding.start({ userId }).pipe(
        Effect.as(Message.SucceededStartOnboarding()),
        Effect.catch((error) => Effect.succeed(Message.FailedStartOnboarding({ problem: toProblem(error) }))),
      );
  },
});

export const SendStep = OnboardingBlock.makeCommand("SendStep", {
  args: { userId: UserId, intent: Intent, resend: Schema.Option(ClientCommandId) },
  messages: [Message.SucceededStep, Message.FailedStep],
  handler: function* () {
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
          Effect.as(Message.SucceededStep()),
          Effect.catch((error) => Effect.succeed(Message.FailedStep({ intent, problem: toProblem(error), commandId }))),
        );
      });
  },
});

export const StopReminders = OnboardingBlock.makeCommand("StopReminders", {
  args: { userId: UserId },
  messages: [Message.SucceededStopReminders, Message.FailedStopReminders],
  handler: function* () {
    const onboarding = yield* Onboarding;

    return ({ userId }) =>
      onboarding.stopReminders({ userId }).pipe(
        Effect.map((progress) => Message.SucceededStopReminders({ progress })),
        Effect.catch((error) => Effect.succeed(Message.FailedStopReminders({ problem: toProblem(error) }))),
      );
  },
});

export const SCREEN_HEADING_ID = "onboarding-screen-heading";

export const FocusScreenHeading = OnboardingBlock.makeCommand("FocusScreenHeading", {
  messages: [Message.CompletedFocusScreenHeading],
  handler: function* () {
    return () =>
      Dom.focus(`#${SCREEN_HEADING_ID}`).pipe(Effect.ignore, Effect.as(Message.CompletedFocusScreenHeading()));
  },
});
