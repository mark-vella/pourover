import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import type * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { CaseErasureResult } from "@pourover/onboarding/Client/CaseStore.external";
import type { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import type { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";

import type { UserRecords } from "./retention/RetentionWorld.ts";

type ClientApi = Effect.Success<typeof ClientOnboardingApi.client>;

/**
 * What a scenario may ask of the runtime under it, and nothing else. A scenario acts as a client through `api`,
 * naming its user on each call with the session header; reads state and records; asks the owner's operations of the
 * world; and waits for a condition within a bound of model time. It may not advance a clock, read a queue, plant a
 * fault at run time or touch storage: faults are planted per user in the world, which both modes share, and a
 * scenario says what it waits for, never for how long it sleeps.
 */
export type ScenarioDriverService = {
  readonly api: ClientApi;
  /**
   * Lets the work a command staged run before the next step: 10 ms of the host's virtual clock in fast, past the alarms
   * that drain it, and nothing in full.
   */
  readonly settle: Effect.Effect<void>;
  readonly state: (input: { readonly userId: string }) => Effect.Effect<ClientOnboardingState>;
  readonly records: (input: { readonly userId: string }) => Effect.Effect<UserRecords>;
  readonly retry: (input: { readonly userId: string }) => Effect.Effect<string>;
  readonly release: (input: { readonly userId: string }) => Effect.Effect<void>;
  readonly residue: (input: {
    readonly userId: string;
    readonly through: number;
  }) => Effect.Effect<ReadonlyArray<{ readonly policy: string; readonly purged: number }>>;
  /** Hands CaseErasure an unresolved expiry at seq 8 of an aggregate that never wrote. */
  readonly deliverToVersionZero: (input: { readonly userId: string }) => Effect.Effect<void>;
  /** Asks the case store to erase that delivery's case itself. */
  readonly eraseVersionZero: (input: { readonly userId: string }) => Effect.Effect<CaseErasureResult>;
  /**
   * Reads `read` until `done` holds and returns that reading, and dies when `within` passes first. Fast reads every
   * 200 ms of virtual time and moves the clock between reads; full reads every 200 ms of real time.
   */
  readonly until: <A, E, R>(input: {
    readonly read: Effect.Effect<A, E, R>;
    readonly done: (value: A) => boolean;
    readonly within: Duration.Input;
  }) => Effect.Effect<A, E, R>;
};

const printJson = Schema.encodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

/** The defect a driver's `until` dies with, naming its bound and the last reading that did not satisfy it. */
export const notArrived = (within: Duration.Input, last: Option.Option<unknown>) => {
  const seen = Option.match(last, {
    onNone: () => "no reading",
    onSome: (value) => `the last reading ${Option.getOrElse(printJson(value), () => "(not printable as JSON)")}`,
  });

  return new Error(
    `The awaited reading did not arrive within ${Duration.format(Duration.fromInputUnsafe(within))}; saw ${seen}`,
  );
};

export class ScenarioDriver extends Context.Service<ScenarioDriver, ScenarioDriverService>()(
  "@pourover/backend/test/scenarios/ScenarioDriver",
) {}
