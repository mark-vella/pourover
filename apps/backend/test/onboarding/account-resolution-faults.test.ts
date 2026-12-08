import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { type AggregateKit, Platform, type SendResult } from "@alchemy.run/domain/Platform";
import { describe, expect, it } from "@effect/vitest";

import { AccountNotWritable, AccountStatus } from "@pourover/onboarding/AccountStatus.external";
import { accountCaseTimings } from "@pourover/onboarding/Client/AccountCase";
import type { AccountResolution } from "@pourover/onboarding/Client/AccountResolutionAuthority.context";
import { ClientOnboarding } from "@pourover/onboarding/Client/ClientOnboarding.aggregate";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { AccountCaseAlertLive } from "../../src/onboarding/AccountCaseAlert.ts";
import { HostedCaseStore } from "../../src/onboarding/CaseStore.ts";
import { composeOnboarding } from "../../src/onboarding/composeOnboarding.ts";
import { CookieActorLookup } from "../support/CookieActorLookup.ts";
import { HostClock, HostProcess, HostQueues, layerHost, layerPlatform } from "../support/InProcessCloudflare.ts";

/** Where a resolution send fails: before the aggregate commits it, or after, losing only its answer. */
type Fault = "before-commit" | "after-commit";

/** One recorded event of a process, at its virtual time. */
type Entry = { readonly at: number; readonly result: string };

/**
 * What one release's process recorded, by user id: its account writes, its RequireAccountResolution sends, and each
 * command its aggregates decided.
 */
interface Records {
  readonly writes: Record<string, globalThis.Array<number>>;
  readonly sends: Record<string, globalThis.Array<Entry>>;
  readonly decided: Record<string, globalThis.Array<Entry>>;
}

const makeRecords = (): Records => ({ writes: {}, sends: {}, decided: {} });

/**
 * Past a delivery's first retry, 2 s after its failure, short of the second, 4 s after that (defaultRetryPolicy in alchemy
 * src/Workers/Workerd/AlarmCallback.ts).
 */
const pastFirstRetry = Duration.seconds(5);

/** Past the 2-minute recheck that AccountWrite schedules (recheckAfter in packages/onboarding/src/Client/AccountWrite.policy.ts). */
const pastRecheck = Duration.seconds(150);

const unwritableAccountStatus = (records: Records) =>
  AccountStatus.toLayer(
    Effect.succeed({
      deleteAuthUser: () => Effect.die("this world deletes no account"),
      markOnboarded: Effect.fnUntraced(function* ({ userId }) {
        const at = yield* Clock.currentTimeMillis;
        (records.writes[userId] ??= []).push(at);

        return yield* AccountNotWritable.make({ reason: "missing-user" });
      }),
    }),
  );

const isRequireAccountResolution = Schema.is(Schema.TaggedStruct("RequireAccountResolution", {}));

const resultOf = (result: SendResult) =>
  Predicate.isTagged(result, "Rejected")
    ? `rejected ${Predicate.isTagged(result.rejection, "AccountResolutionDisabled") ? "AccountResolutionDisabled" : "other"}`
    : "accepted";

/** The kit with each command its decide runs recorded in this process, with the events it decided. */
const decidedBy = (records: Records, kit: AggregateKit): AggregateKit => ({
  ...kit,
  handle: (input) =>
    Effect.tap(kit.handle(input), (result) =>
      Effect.sync(() => {
        const tag =
          Predicate.hasProperty(input.command, "_tag") && Predicate.isString(input.command._tag)
            ? input.command._tag
            : "untagged";

        const outcome = Predicate.isTagged(result, "Rejected") ? "rejected" : `${result.events.length} events`;

        (records.decided[input.id] ??= []).push({ at: input.now, result: `${tag} ${outcome}` });
      }),
    ),
});

/** The platform with every RequireAccountResolution send recorded, and failed once per user as `faults` names. */
const failingResolutionSends = (records: Records, faults: Map<string, Fault>) =>
  Layer.effect(
    Platform,
    Effect.gen(function* () {
      const platform = yield* Platform;

      return Platform.of({
        ...platform,
        model: (model) =>
          Effect.map(platform.model(model), (host) => ({
            ...host,
            aggregate: (aggregate, kit) =>
              Effect.map(host.aggregate(aggregate, decidedBy(records, kit)), (store) => ({
                ...store,
                send: Effect.fnUntraced(function* (id, command, meta) {
                  if (!isRequireAccountResolution(command)) {
                    return yield* store.send(id, command, meta);
                  }

                  const record = (result: string) =>
                    Effect.flatMap(Clock.currentTimeMillis, (at) =>
                      Effect.sync(() => void (records.sends[id] ??= []).push({ at, result })),
                    );

                  const fault = Option.fromNullishOr(faults.get(id));
                  faults.delete(id);

                  if (Option.contains(fault, "before-commit")) {
                    yield* record("lost before commit");

                    return yield* Effect.die("injected: resolution send lost before its commit");
                  }

                  const result = yield* store.send(id, command, meta);

                  if (Option.contains(fault, "after-commit")) {
                    yield* record(`${resultOf(result)}, answer lost`);

                    return yield* Effect.die("injected: resolution answer lost after its commit");
                  }

                  yield* record(resultOf(result));

                  return result;
                }),
              })),
          })),
      });
    }),
  );

/**
 * One release's process on `host`: the onboarding model with `accountResolution` as its parsed ACCOUNT_RESOLUTION, as
 * the Onboarding Worker reads it at init, over an account that is never writable.
 */
const release = (
  host: Context.Context<Layer.Success<typeof layerHost>>,
  {
    accountResolution,
    records,
    faults,
  }: {
    readonly accountResolution: AccountResolution;
    readonly records: Records;
    readonly faults: Map<string, Fault>;
  },
) =>
  Layer.build(
    composeOnboarding(accountResolution, accountCaseTimings).pipe(
      Layer.provide(
        Layer.mergeAll(
          CookieActorLookup,
          unwritableAccountStatus(records),
          ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
          ReminderOffsets.layer,
          HostedCaseStore,
          AccountCaseAlertLive,
        ),
      ),
      Layer.provide(failingResolutionSends(records, faults)),
      Layer.provide(layerPlatform),
      Layer.provideMerge(Layer.succeedContext(host)),
    ),
  );

const as = (userId: string) => ({ headers: { cookie: `session=${userId}` } });

const profile = { displayName: "Sam", countryCode: "MT" } as const;

const submitted = Effect.fnUntraced(function* (userId: string) {
  const api = yield* ClientOnboardingApi.clientInProcess;
  const target = UserId.make(userId);

  yield* api.SaveProfile({ userId: target, profile }, as(userId));
  yield* api.AcceptTerms({ userId: target }, as(userId));
  yield* api.Submit({ userId: target }, as(userId));
});

const accountWriteOf = Effect.fnUntraced(function* (userId: string) {
  const onboardings = yield* ClientOnboarding;
  const state = yield* onboardings.get(UserId.make(userId));

  return Predicate.isTagged(state, "Finishing")
    ? `${state.accountWrite._tag} ${state.accountWrite.attempt}`
    : state._tag;
});

const accountWritesOf = (userIds: ReadonlyArray<string>) => Effect.forEach(userIds, accountWriteOf, { concurrency: 1 });

/** A user's writes, sends and decided commands, each counted from `from`. */
const recordedFrom = (records: Records, userId: string, from: number) => ({
  writes: Array.map(records.writes[userId] ?? [], (at) => at - from),
  sends: Array.map(records.sends[userId] ?? [], ({ at, result }) => `${at - from}: ${result}`),
  decided: Array.map(records.decided[userId] ?? [], ({ at, result }) => `${at - from}: ${result}`),
});

describe("account resolution faults", () => {
  it.effect(
    "saves a resolution whose send failed before or after its commit without a resubmit, and keeps it across a restart that rolls the writer back",
    () =>
      Effect.gen(function* () {
        const host = yield* Layer.build(layerHost);
        const clock = Context.get(host, HostClock);
        const queues = Context.get(host, HostQueues);
        const recording = makeRecords();
        const rolledBack = makeRecords();

        const writer = yield* release(host, {
          accountResolution: "record",
          records: recording,
          faults: new Map([
            ["u-precommit", "before-commit"],
            ["u-lost", "after-commit"],
          ]),
        });

        const { submittedAt, saved } = yield* Effect.gen(function* () {
          const at = yield* Clock.currentTimeMillis;
          yield* submitted("u-precommit");
          yield* submitted("u-lost");
          yield* clock.advanceTo({ at: DateTime.addDuration(DateTime.makeUnsafe(at), pastFirstRetry) });

          const savedStates = yield* accountWritesOf(["u-precommit", "u-lost"]);

          return { submittedAt: at, saved: savedStates };
        }).pipe(Effect.provideContext(writer));

        const beforeRestart = {
          precommit: recordedFrom(recording, "u-precommit", submittedAt),
          lost: recordedFrom(recording, "u-lost", submittedAt),
        };

        // The rolled-back release: no ACCOUNT_RESOLUTION binding, which readAccountResolution reads as retry.
        const reader = yield* release(host, { accountResolution: "retry", records: rolledBack, faults: new Map() });
        yield* Context.get(host, HostProcess).restart;

        const { retained, afterSubmittedAt, after, kept, nextAlarms } = yield* Effect.gen(function* () {
          const retainedStates = yield* accountWritesOf(["u-precommit", "u-lost"]);
          const at = yield* Clock.currentTimeMillis;
          yield* submitted("u-after");
          yield* clock.advanceTo({ at: DateTime.addDuration(DateTime.makeUnsafe(at), pastFirstRetry) });
          const afterState = yield* accountWriteOf("u-after");
          const afterRecords = recordedFrom(rolledBack, "u-after", at);

          yield* clock.advanceTo({ at: DateTime.addDuration(DateTime.makeUnsafe(submittedAt), pastRecheck) });
          const keptStates = yield* accountWritesOf(["u-precommit", "u-lost"]);

          const alarms = yield* Effect.forEach(
            ["u-precommit", "u-lost"],
            (userId) =>
              Effect.map(
                queues.queueOf({
                  object: `Onboarding.Domain/Onboarding.ClientOnboardingAggregate/${userId}`,
                  queue: "outbox",
                }),
                ({ alarm }) => (alarm === null ? null : alarm - submittedAt),
              ),
            { concurrency: 1 },
          );

          return {
            retained: retainedStates,
            afterSubmittedAt: at - submittedAt,
            after: { state: afterState, ...afterRecords },
            kept: keptStates,
            nextAlarms: alarms,
          };
        }).pipe(Effect.provideContext(reader));

        expect({
          saved,
          beforeRestart,
          afterRestart: {
            writer: {
              precommit: recordedFrom(recording, "u-precommit", submittedAt),
              lost: recordedFrom(recording, "u-lost", submittedAt),
            },
            reader: {
              precommit: recordedFrom(rolledBack, "u-precommit", submittedAt),
              lost: recordedFrom(rolledBack, "u-lost", submittedAt),
            },
          },
          retained,
          afterSubmittedAt,
          after,
          kept,
          nextAlarms,
        }).toStrictEqual({
          saved: ["ResolutionRequired 1", "ResolutionRequired 1"],
          // The send lost before its commit never reached decide; the one whose answer was lost committed once.
          beforeRestart: {
            precommit: {
              writes: [2, 2_002],
              sends: ["2: lost before commit", "2002: accepted"],
              decided: [
                "0: SaveProfile 1 events",
                "0: AcceptTerms 1 events",
                "0: Submit 1 events",
                "2002: RequireAccountResolution 1 events",
              ],
            },
            lost: {
              writes: [2],
              sends: ["2: accepted, answer lost"],
              decided: [
                "0: SaveProfile 1 events",
                "0: AcceptTerms 1 events",
                "0: Submit 1 events",
                "2: RequireAccountResolution 1 events",
              ],
            },
          },
          // The writer's process records nothing after the restart. The reader's runs each recheck at 120 s, which decides
          // nothing for a resolved attempt, and writes neither account. These reader entries are the only proof the restart
          // happened: `after` below passes with the restart removed, so keep them.
          afterRestart: {
            writer: {
              precommit: {
                writes: [2, 2_002],
                sends: ["2: lost before commit", "2002: accepted"],
                decided: [
                  "0: SaveProfile 1 events",
                  "0: AcceptTerms 1 events",
                  "0: Submit 1 events",
                  "2002: RequireAccountResolution 1 events",
                ],
              },
              lost: {
                writes: [2],
                sends: ["2: accepted, answer lost"],
                decided: [
                  "0: SaveProfile 1 events",
                  "0: AcceptTerms 1 events",
                  "0: Submit 1 events",
                  "2: RequireAccountResolution 1 events",
                ],
              },
            },
            reader: {
              precommit: { writes: [], sends: [], decided: ["120000: RecheckAccountWrite 0 events"] },
              lost: { writes: [], sends: [], decided: ["120000: RecheckAccountWrite 0 events"] },
            },
          },
          retained: ["ResolutionRequired 1", "ResolutionRequired 1"],
          afterSubmittedAt: 5_000,
          // Without record, decide refuses the resolution, so the policy dies and its callback redelivers it 2 s later.
          after: {
            state: "Pending 1",
            writes: [2, 2_002],
            sends: ["2: rejected AccountResolutionDisabled", "2002: rejected AccountResolutionDisabled"],
            decided: [
              "0: SaveProfile 1 events",
              "0: AcceptTerms 1 events",
              "0: Submit 1 events",
              "2: RequireAccountResolution rejected",
              "2002: RequireAccountResolution rejected",
            ],
          },
          kept: ["ResolutionRequired 1", "ResolutionRequired 1"],
          // The recheck at 120 s has fired on the reader's process; the next alarm is the first reminder, 12 hours
          // after the terms (ReminderOffsets.defaults).
          nextAlarms: [43_200_000, 43_200_000],
        });
      }).pipe(Effect.scoped),
  );
});
