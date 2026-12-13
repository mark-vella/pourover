import * as Match from "effect/Match";
import type * as Stream from "effect/Stream";

import type { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";

import type { StepFailure } from "../../service/Onboarding.ts";
import { Problem } from "./model.ts";

/** Union of expected errors emitted by the `ClientProgress` live watch stream. */
export type WatchFailure = Stream.Error<ReturnType<typeof ClientOnboardingApi.Client.Service.ClientProgress.watch>>;

/** Maps an onboarding command failure to the onboarding page's `Problem` union by tag. */
export const toProblem = (error: StepFailure): Problem =>
  Match.valueTags(error, {
    StepNotAllowed: (err) => Problem.StepNotAllowed({ step: err.step }),
    OnboardingForbidden: () => Problem.Forbidden(),
    Unauthorized: () => Problem.SignedOut(),
    AuthenticationUnavailable: () => Problem.Unavailable(),
    OnboardingUnavailable: () => Problem.Unavailable(),
  });

/** Maps a `ClientProgress` live watch failure to the onboarding page's `Problem` union by tag. */
export const toWatchProblem = (error: WatchFailure): Problem =>
  Match.valueTags(error, {
    OnboardingForbidden: () => Problem.Forbidden(),
    Unauthorized: () => Problem.SignedOut(),
    AuthenticationUnavailable: () => Problem.Unavailable(),
    ClientCommandIdRefused: () => Problem.Unavailable(),
    RpcClientError: () => Problem.Unavailable(),
  });
