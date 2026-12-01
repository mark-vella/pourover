import * as Match from "effect/Match";

import type { StepFailure } from "../../../../service/Onboarding.ts";
import type { WatchFailure } from "../../../../service/onboardingApi.ts";
import { Problem } from "./model.ts";

export const toProblem = (error: StepFailure): Problem =>
  Match.valueTags(error, {
    StepNotAllowed: ({ step }) => Problem.StepNotAllowed({ step }),
    OnboardingForbidden: () => Problem.Forbidden(),
    Unauthorized: () => Problem.SignedOut(),
    AuthenticationUnavailable: () => Problem.Unavailable(),
    OnboardingUnavailable: () => Problem.Unavailable(),
  });

export const toWatchProblem = (error: WatchFailure): Problem =>
  Match.valueTags(error, {
    OnboardingForbidden: () => Problem.Forbidden(),
    Unauthorized: () => Problem.SignedOut(),
    AuthenticationUnavailable: () => Problem.Unavailable(),
    ClientCommandIdRefused: () => Problem.Unavailable(),
    RpcClientError: () => Problem.Unavailable(),
  });
