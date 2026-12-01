import type * as Stream from "effect/Stream";

import * as DomainFoldkit from "@alchemy.run/domain/Foldkit";

import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";

export const OnboardingApi = DomainFoldkit.make(ClientOnboardingApi);

export type WatchFailure = Stream.Error<ReturnType<typeof ClientOnboardingApi.Client.Service.ClientProgress.watch>>;
