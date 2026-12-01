import * as Effect from "effect/Effect";

import * as Domain from "@alchemy.run/domain";

import { OnboardingForbidden } from "../OnboardingForbidden.rejection.ts";
import { Session } from "../Session.middleware.ts";
import type { UserId } from "../UserId.ts";
import { ClientOnboarding } from "./ClientOnboarding.aggregate.ts";
import { ClientOnboardingState } from "./ClientOnboardingState.ts";
import { ownWorkflow } from "./ownWorkflow.ts";

type ClientOnboardingEvent = Domain.Aggregate.EventOf<typeof ClientOnboarding>;

type EventTag = ClientOnboardingEvent["_tag"];

// oxlint-disable-next-line anti-slop-effect/no-manual-tagged-type -- Types.ExtractTag tests `K extends T` in reverse, so for the generic T of evolveOne TypeScript cannot index Evolve[T] with `event._tag` (TS2322 at the `apply` binding); Extract keeps the tag narrowed to T
type ByTag<T extends EventTag> = Extract<ClientOnboardingEvent, { readonly _tag: T }>;

type Evolve = {
  readonly [T in EventTag]: (
    state: ClientOnboardingState,
    event: ByTag<T>,
    envelope: Domain.Aggregate.Envelope<UserId>,
  ) => ClientOnboardingState;
};

const aggregateEvolve: Evolve = ClientOnboarding.definition.evolve;

const evolveOne = <T extends EventTag>(
  state: ClientOnboardingState,
  event: ByTag<T>,
  envelope: Domain.Aggregate.Envelope<UserId>,
): ClientOnboardingState => {
  const apply: Evolve[T] = aggregateEvolve[event._tag];

  return apply(state, event, envelope);
};

export class ClientProgress extends Domain.View(
  "ClientProgress",
  {
    from: [ClientOnboarding],
    key: ClientOnboarding,
    middleware: [Session],
    rejects: [OnboardingForbidden],
    state: ClientOnboardingState,
    initial: ClientOnboarding.definition.initial,
    events: [],
    evolve: {
      ClientOnboarding: (state, event, { source, envelope }) => evolveOne(state, event, { ...envelope, id: source.id }),
    },
  },
  {
    description:
      "The client's own onboarding state, as the aggregate holds it, read once or watched; a key never written reads as null, and a sender who is not that client gets OnboardingForbidden.",
  },
) {}

export const ClientProgressLive = ClientProgress.toLayer(
  Effect.succeed(
    Effect.fn(function* (request) {
      yield* ownWorkflow(request.key.id);
    }),
  ),
);
