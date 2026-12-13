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

/** Error indicating that the onboarding service could not be reached or did not reply within the call deadline. */
export class OnboardingUnavailable extends Schema.TaggedError<
  OnboardingUnavailable,
  { readonly brand: unique symbol }
>()("OnboardingUnavailable", {}) {}

type ReadFailure =
  | ReturnType<typeof OnboardingForbidden.make>
  | Unauthorized
  | AuthenticationUnavailable
  | OnboardingUnavailable;

/** Union of expected errors returned by onboarding step commands. */
export type StepFailure = ReadFailure | ReturnType<typeof StepNotAllowed.make>;

/** Union of expected errors returned by client account deletion. */
export type DeletionFailure = ReadFailure | ReturnType<typeof ReauthenticationRequired.make>;

/** Service interface for issuing client onboarding and account-deletion commands over RPC. */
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

/** Service that wraps `ClientOnboardingApi` commands with a 20-second deadline and transport error translation. */
export class Onboarding extends Context.Service<Onboarding, OnboardingService>()(
  "@pourover/www-app/service/Onboarding",
  {
    make: Effect.gen(function* () {
      const client = yield* ClientOnboardingApi.Client;

      const overTransport = <A, E>(effect: Effect.Effect<A, E>) =>
        effect.pipe(
          Effect.catchTags({
            RpcClientError: () => OnboardingUnavailable.make({}),
            ClientCommandIdRefused: Effect.die,
            CommandIdReused: Effect.die,
            ConsistencyTimeout: Effect.die,
          }),
          Effect.timeoutOrElse({ duration: CALL_DEADLINE, orElse: () => OnboardingUnavailable.make({}) }),
        );

      return {
        start: (input) =>
          client.StartOnboarding({ userId: input.userId }).pipe(
            Effect.map((result) => result.reply),
            overTransport,
          ),
        saveProfile: (input) =>
          client.SaveProfile({ userId: input.userId, profile: input.profile }, { commandId: input.commandId }).pipe(
            Effect.map((result) => result.reply),
            overTransport,
          ),
        acceptTerms: (input) =>
          client.AcceptTerms({ userId: input.userId }, { commandId: input.commandId }).pipe(
            Effect.map((result) => result.reply),
            overTransport,
          ),
        submit: (input) =>
          client.Submit({ userId: input.userId }, { commandId: input.commandId }).pipe(
            Effect.map((result) => result.reply),
            overTransport,
          ),
        stopReminders: (input) =>
          client.StopReminders({ userId: input.userId }).pipe(
            Effect.map((result) => result.reply),
            overTransport,
          ),
        deleteAccount: (input) =>
          client.DeleteAccount({ userId: input.userId }, { commandId: input.commandId }).pipe(
            Effect.map((result) => result.reply),
            overTransport,
          ),
      };
    }),
  },
) {
  /** Builds a Layer providing `Onboarding` and `ClientOnboardingApi.Client` over a shared WebSocket protocol at `appOrigin`. */
  static readonly layerAt = (appOrigin: string) =>
    Layer.effect(this, this.make).pipe(
      Layer.provideMerge(ClientOnboardingApi.layerClient),
      Layer.provide(Domain.protocolWebSocket(`${appOrigin}${ONBOARDING_API_PATH}`)),
    );
}
