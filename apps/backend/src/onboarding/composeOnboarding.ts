import * as Layer from "effect/Layer";

import type { AccountCaseTimings } from "@pourover/onboarding/Client/AccountCase";
import type { AccountResolution } from "@pourover/onboarding/Client/AccountResolutionAuthority.context";
import { Onboarding, onboardingHandlers } from "@pourover/onboarding/Onboarding.model";

import { SessionLive } from "./Session.ts";

/** Hosts the onboarding model with the real middleware. */
export const composeOnboarding = (accountResolution: AccountResolution, timings: AccountCaseTimings) =>
  SessionLive.pipe(Layer.provideMerge(Onboarding.layer(onboardingHandlers(accountResolution, timings))));
