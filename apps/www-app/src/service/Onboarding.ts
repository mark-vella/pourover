import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import type { ReauthenticationRequired } from "@pourover/onboarding/Client/ReauthenticationRequired.rejection";
import type { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import type { OnboardingForbidden } from "@pourover/onboarding/OnboardingForbidden.rejection";
import type { Profile } from "@pourover/onboarding/Profile";
import type { Progress } from "@pourover/onboarding/Progress";
import type { AuthenticationUnavailable, Unauthorized } from "@pourover/onboarding/Session.middleware";
import type { StepNotAllowed } from "@pourover/onboarding/StepNotAllowed.rejection";
import type { UserId } from "@pourover/onboarding/UserId";

export class OnboardingUnavailable extends Schema.TaggedError<
  OnboardingUnavailable,
  { readonly brand: unique symbol }
>()("OnboardingUnavailable", {}) {}

type ReadFailure =
  | ReturnType<typeof OnboardingForbidden.make>
  | Unauthorized
  | AuthenticationUnavailable
  | OnboardingUnavailable;

export type StepFailure = ReadFailure | ReturnType<typeof StepNotAllowed.make>;

export type DeletionFailure = ReadFailure | ReturnType<typeof ReauthenticationRequired.make>;

export type OnboardingService = {
  readonly start: (input: { readonly userId: UserId }) => Effect.Effect<Progress, ReadFailure>;
  readonly saveProfile: (input: {
    readonly userId: UserId;
    readonly profile: Profile;
    readonly commandId: ClientCommandId;
  }) => Effect.Effect<Progress, StepFailure>;
  readonly acceptTerms: (input: {
    readonly userId: UserId;
    readonly commandId: ClientCommandId;
  }) => Effect.Effect<Progress, StepFailure>;
  readonly submit: (input: {
    readonly userId: UserId;
    readonly commandId: ClientCommandId;
  }) => Effect.Effect<Progress, StepFailure>;
  readonly stopReminders: (input: { readonly userId: UserId }) => Effect.Effect<Progress, ReadFailure>;
  readonly deleteAccount: (input: {
    readonly userId: UserId;
    readonly commandId: ClientCommandId;
  }) => Effect.Effect<Progress, DeletionFailure>;
};

const ONBOARDING_API_PATH = "/api/onboarding/client";

const CALL_DEADLINE = Duration.seconds(20);

export class Onboarding extends Context.Service<Onboarding, OnboardingService>()(
  "@pourover/www-app/service/Onboarding",
  {
    make: Effect.gen(function* () {
      const client = yield* ClientOnboardingApi.Client;

      const overTransport = <A, E>(effect: Effect.Effect<A, E>) =>
        effect.pipe(
          Effect.catchTags({
            RpcClientError: () => Effect.fail(OnboardingUnavailable.make({})),
            ClientCommandIdRefused: Effect.die,
            CommandIdReused: Effect.die,
            ConsistencyTimeout: Effect.die,
          }),
          Effect.timeoutOrElse({ duration: CALL_DEADLINE, orElse: () => Effect.fail(OnboardingUnavailable.make({})) }),
        );

      return {
        start: ({ userId }) =>
          client.StartOnboarding({ userId }).pipe(
            Effect.map(({ reply }) => reply),
            overTransport,
          ),
        saveProfile: ({ userId, profile, commandId }) =>
          client.SaveProfile({ userId, profile }, { commandId }).pipe(
            Effect.map(({ reply }) => reply),
            overTransport,
          ),
        acceptTerms: ({ userId, commandId }) =>
          client.AcceptTerms({ userId }, { commandId }).pipe(
            Effect.map(({ reply }) => reply),
            overTransport,
          ),
        submit: ({ userId, commandId }) =>
          client.Submit({ userId }, { commandId }).pipe(
            Effect.map(({ reply }) => reply),
            overTransport,
          ),
        stopReminders: ({ userId }) =>
          client.StopReminders({ userId }).pipe(
            Effect.map(({ reply }) => reply),
            overTransport,
          ),
        deleteAccount: ({ userId, commandId }) =>
          client.DeleteAccount({ userId }, { commandId }).pipe(
            Effect.map(({ reply }) => reply),
            overTransport,
          ),
      };
    }),
  },
) {
  static readonly layerAt = (appOrigin: string) =>
    Layer.effect(this, this.make).pipe(
      Layer.provideMerge(ClientOnboardingApi.layerClient),
      Layer.provide(Domain.protocolWebSocket(`${appOrigin}${ONBOARDING_API_PATH}`)),
    );
}
