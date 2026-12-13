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
import { expect, it } from "@effect/vitest";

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
import * as InProcessCloudflare from "../support/InProcessCloudflare.ts";

/** Fault injection point for a resolution send: before the aggregate commits, or after committing when the answer is lost. */
type Fault = "before-commit" | "after-commit";

/** Recorded event of a release process with its virtual timestamp and outcome. */
type Entry = { readonly at: number; readonly result: string };

/** Recorded per-user account writes, resolution sends, and decided commands for one release process. */
interface Records {
  readonly writes: Record<string, globalThis.Array<number>>;
  readonly sends: Record<string, globalThis.Array<Entry>>;
  readonly decided: Record<string, globalThis.Array<Entry>>;
}

const makeRecords = (): Records => ({ writes: {}, sends: {}, decided: {} });

/** Duration past a delivery's first retry (2 s) and short of its second (4 s later; `defaultRetryPolicy` in alchemy `src/Workers/Workerd/AlarmCallback.ts`). */
const pastFirstRetry = Duration.seconds(5);

/** Duration past the 2-minute recheck that `AccountWrite` schedules (`recheckAfter` in `packages/onboarding/src/Client/AccountWrite.policy.ts`). */
const pastRecheck = Duration.seconds(150);

const unwritableAccountStatus = (records: Records) =>
  AccountStatus.toLayer(
    Effect.succeed({
      deleteAuthUser: () => Effect.die("this world deletes no account"),
      markOnboarded: Effect.fnUntraced(function* (input) {
        const at = yield* Clock.currentTimeMillis;
        (records.writes[input.userId] ??= []).push(at);

        return yield* AccountNotWritable.make({ reason: "missing-user" });
      }),
    }),
  );

const isRequireAccountResolution = Schema.is(Schema.TaggedStruct("RequireAccountResolution", {}));

const resultOf = (result: SendResult) => {
  if (!Predicate.isTagged(result, "Rejected")) {
    return "accepted";
  }

  return Predicate.isTagged(result.rejection, "AccountResolutionDisabled")
    ? "rejected AccountResolutionDisabled"
    : "rejected other";
};

/** Wraps an aggregate kit to record each decided command and its outcome in `records`. */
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

/** Builds a `Platform` layer that records every `RequireAccountResolution` send and injects one fault per user in `faults`. */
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

                  const maybeFault = Option.fromNullishOr(faults.get(id));
                  faults.delete(id);

                  if (Option.contains(maybeFault, "before-commit")) {
                    yield* record("lost before commit");

                    return yield* Effect.die("injected: resolution send lost before its commit");
                  }

                  const result = yield* store.send(id, command, meta);

                  if (Option.contains(maybeFault, "after-commit")) {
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

/** Builds one release process on `host` with the given `ACCOUNT_RESOLUTION` mode over an unwritable account status. */
const release = (
  host: Context.Context<Layer.Success<typeof InProcessCloudflare.layerHost>>,
  options: {
    readonly accountResolution: AccountResolution;
    readonly records: Records;
    readonly faults: Map<string, Fault>;
  },
) =>
  Layer.build(
    composeOnboarding(options.accountResolution, accountCaseTimings).pipe(
      Layer.provide([
        CookieActorLookup,
        unwritableAccountStatus(options.records),
        ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
        ReminderOffsets.layer,
        HostedCaseStore,
        AccountCaseAlertLive,
      ]),
      Layer.provide(failingResolutionSends(options.records, options.faults)),
      Layer.provide(InProcessCloudflare.layerPlatform),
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

/** Returns a user's recorded writes, sends, and decided commands with timestamps relative to `from`. */
const recordedFrom = (records: Records, input: { readonly userId: string; readonly from: number }) => ({
  writes: Array.map(records.writes[input.userId] ?? [], (at) => at - input.from),
  sends: Array.map(records.sends[input.userId] ?? [], (entry) => `${entry.at - input.from}: ${entry.result}`),
  decided: Array.map(records.decided[input.userId] ?? [], (entry) => `${entry.at - input.from}: ${entry.result}`),
});

it.effect(
  "saves a resolution whose send failed before or after its commit without a resubmit, and keeps it across a restart that rolls the writer back",
  () =>
    Effect.gen(function* () {
      const host = yield* Layer.build(InProcessCloudflare.layerHost);
      const clock = Context.get(host, InProcessCloudflare.HostClock);
      const queues = Context.get(host, InProcessCloudflare.HostQueues);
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
        precommit: recordedFrom(recording, { userId: "u-precommit", from: submittedAt }),
        lost: recordedFrom(recording, { userId: "u-lost", from: submittedAt }),
      };

      // The rolled-back release: no ACCOUNT_RESOLUTION binding, which readAccountResolution reads as retry.
      const reader = yield* release(host, { accountResolution: "retry", records: rolledBack, faults: new Map() });
      yield* Context.get(host, InProcessCloudflare.HostProcess).restart;

      const { retained, afterSubmittedAt, after, kept, nextAlarms } = yield* Effect.gen(function* () {
        const retainedStates = yield* accountWritesOf(["u-precommit", "u-lost"]);
        const at = yield* Clock.currentTimeMillis;
        yield* submitted("u-after");
        yield* clock.advanceTo({ at: DateTime.addDuration(DateTime.makeUnsafe(at), pastFirstRetry) });
        const afterState = yield* accountWriteOf("u-after");
        const afterRecords = recordedFrom(rolledBack, { userId: "u-after", from: at });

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
              (queue) => (queue.alarm === null ? null : queue.alarm - submittedAt),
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
            precommit: recordedFrom(recording, { userId: "u-precommit", from: submittedAt }),
            lost: recordedFrom(recording, { userId: "u-lost", from: submittedAt }),
          },
          reader: {
            precommit: recordedFrom(rolledBack, { userId: "u-precommit", from: submittedAt }),
            lost: recordedFrom(rolledBack, { userId: "u-lost", from: submittedAt }),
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
