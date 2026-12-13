import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as String from "effect/String";

import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import { type Delivery, Platform, type PolicyKit } from "@alchemy.run/domain/Platform";
import { expect, it } from "@effect/vitest";

import { AccountNotWritable, AccountStatus } from "@pourover/onboarding/AccountStatus.external";
import type { AccountCaseTimings } from "@pourover/onboarding/Client/AccountCase";
import { AccountCaseAlert } from "@pourover/onboarding/Client/AccountCaseAlert.external";
import { ClientOnboarding } from "@pourover/onboarding/Client/ClientOnboarding.aggregate";
import { DeleteAccount } from "@pourover/onboarding/Client/DeleteAccount.command";
import { ExpireWorkflow } from "@pourover/onboarding/Client/ExpireWorkflow.command";
import { Generation } from "@pourover/onboarding/Client/Generation";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { CurrentActor } from "@pourover/onboarding/CurrentActor.context";
import { UserId } from "@pourover/onboarding/UserId";

import { CaseStoreLive } from "../../src/onboarding/CaseStore.ts";
import { composeOnboarding } from "../../src/onboarding/composeOnboarding.ts";
import { CookieActorLookup } from "../support/CookieActorLookup.ts";
import * as InProcessCloudflare from "../support/InProcessCloudflare.ts";

const holdTimings: AccountCaseTimings = {
  review: Duration.seconds(4),
  finalNotice: Duration.seconds(8),
  expiry: Duration.seconds(12),
};

/**
 * Past a held row's first runs: at once, then 2 s, 4 s, 8 s and 16 s after each failure (defaultRetryPolicy in alchemy
 * src/Workers/Workerd/AlarmCallback.ts).
 */
const pastFirstRetry = Duration.seconds(55);

/** Covers the held rows' next retry, at most 32 s after their run before the restart (AlarmCallback.ts there). */
const handOnWindow = Duration.seconds(90);

type Run = { readonly tag: string; readonly seq: number; readonly outcome: string };

/** What one release's process recorded of its CaseErasure runs and history erases, by user id. */
interface Records {
  readonly runs: globalThis.Record<string, globalThis.Array<Run>>;
  readonly erases: globalThis.Record<string, number>;
}

const makeRecords = (): Records => ({ runs: {}, erases: {} });

const writerTags = new Set(["AccountDeletionRequested", "WorkflowExpired"]);

const userOf = (source: string) =>
  Function.pipe(source, String.indexOf("/"), Option.match({ onNone: () => 0, onSome: (at) => at + 1 }), (start) =>
    Function.pipe(source, String.slice(start)),
  );

const recordRun = (records: Records, delivery: Delivery, outcome: string) =>
  Effect.sync(
    () => void (records.runs[userOf(delivery.source)] ??= []).push({ tag: delivery.tag, seq: delivery.seq, outcome }),
  );

/**
 * The readers release's CaseErasure died on both writer tags, and later releases erase them, so the readers side pins
 * that hold to keep measuring what a rollback to the readers leaves (AGENTS.md, "Account deletion has a floor"). The
 * writer stands in for the release after it, which acknowledges them.
 */
const observedErasure = (records: Records, kit: PolicyKit, writer: boolean): PolicyKit => ({
  ...kit,
  run: (delivery) => {
    if (writerTags.has(delivery.tag)) {
      return writer
        ? recordRun(records, delivery, "writer-acknowledged")
        : recordRun(records, delivery, "died").pipe(
            Effect.andThen(Effect.die(`the readers release holds ${delivery.tag}`)),
          );
    }

    return kit
      .run(delivery)
      .pipe(Effect.onExit((exit) => recordRun(records, delivery, Exit.isSuccess(exit) ? "ok" : "died")));
  },
});

const observedPlatform = (records: Records, writer: boolean) =>
  Layer.effect(
    Platform,
    Effect.gen(function* () {
      const platform = yield* Platform;

      return Platform.of({
        ...platform,
        model: (model) =>
          Effect.map(platform.model(model), (host) => ({
            ...host,
            policy: (policy, kit) =>
              host.policy(policy, policy.policyName === "CaseErasure" ? observedErasure(records, kit, writer) : kit),
          })),
      });
    }),
  );

const countingErasure = (records: Records) =>
  Layer.effect(
    DomainCloudflare.DomainErasure,
    Effect.gen(function* () {
      const erasure = yield* DomainCloudflare.DomainErasure;

      return DomainCloudflare.DomainErasure.of({
        ...erasure,
        eraseHistory: (target, request) =>
          Effect.tap(erasure.eraseHistory(target, request), () =>
            Effect.sync(() => {
              records.erases[target.id] = (records.erases[target.id] ?? 0) + 1;
            }),
          ),
      });
    }),
  ).pipe(Layer.provide(DomainCloudflare.layerErasure));

const unwritableAccountStatus = AccountStatus.toLayer(
  Effect.succeed({
    deleteAuthUser: () => Effect.die("this world deletes no account"),
    markOnboarded: () => AccountNotWritable.make({ reason: "missing-user" }),
  }),
);

/**
 * One release's process on `host`: the onboarding model under `record` with 4, 8 and 12-second case timings, its
 * CaseErasure holding the writer tags unless `writer` is set.
 */
const release = (
  host: Context.Context<Layer.Success<typeof InProcessCloudflare.layerHost>>,
  records: Records,
  writer: boolean,
) =>
  Layer.build(
    composeOnboarding("record", holdTimings).pipe(
      Layer.provide([
        CookieActorLookup,
        unwritableAccountStatus,
        ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
        ReminderOffsets.layer,
        CaseStoreLive.pipe(Layer.provide(countingErasure(records))),
        AccountCaseAlert.toLayer(Effect.succeed({ raise: () => Effect.void })),
      ]),
      Layer.provide(observedPlatform(records, writer)),
      Layer.provide(InProcessCloudflare.layerPlatform),
      Layer.provideMerge(Layer.succeedContext(host)),
    ),
  );

const as = (userId: string) => ({ headers: { cookie: `session=${userId}` } });

const profile = { displayName: "Sam", countryCode: "MT" } as const;

/** Sends each step as its client, letting the deliveries each commit hands to `waitUntil` settle before the next. */
const saved = Effect.fnUntraced(function* (userId: string) {
  const api = yield* ClientOnboardingApi.clientInProcess;
  const clock = yield* InProcessCloudflare.HostClock;

  yield* api.SaveProfile({ userId: UserId.make(userId), profile }, as(userId));
  yield* clock.settle;
});

const openCase = Effect.fnUntraced(function* (userId: string) {
  const api = yield* ClientOnboardingApi.clientInProcess;
  const clock = yield* InProcessCloudflare.HostClock;
  const target = UserId.make(userId);

  yield* saved(userId);
  yield* api.AcceptTerms({ userId: target }, as(userId));
  yield* clock.settle;
  yield* api.Submit({ userId: target }, as(userId));
  yield* clock.settle;
});

/** The client's own deletion, as the deletion writer's Api serves it, from a session that started now. */
const deleted = Effect.fnUntraced(function* (userId: string) {
  const onboardings = yield* ClientOnboarding;
  const clock = yield* InProcessCloudflare.HostClock;
  const sessionStartedAt = yield* DateTime.now;

  yield* onboardings
    .send(DeleteAccount.make({ userId: UserId.make(userId) }))
    .pipe(Effect.provideService(CurrentActor, { userId, role: "client", status: "created", sessionStartedAt }));
  yield* clock.settle;
});

/** The churn expiry writer's job, fired for the workflow's first generation. */
const expiredWorkflow = Effect.fnUntraced(function* (userId: string) {
  const onboardings = yield* ClientOnboarding;
  const clock = yield* InProcessCloudflare.HostClock;

  yield* onboardings.send(ExpireWorkflow.make({ userId: UserId.make(userId), generation: Generation.make(1) }));
  yield* clock.settle;
});

const tagOf = Effect.fnUntraced(function* (userId: string) {
  const onboardings = yield* ClientOnboarding;
  const state = yield* onboardings.get(UserId.make(userId));

  return state._tag;
});

const runsOf = (records: Records, userId: string) => records.runs[userId] ?? [];

const readerRunCount = (records: Records) => Array.flatten(Record.values(records.runs)).length;

const outcomesOf = (runs: ReadonlyArray<Run>) => Array.map(runs, (run) => `${run.tag} ${run.seq}: ${run.outcome}`);

it.effect(
  "keeps a held deletion and workflow expiry for the next release, and holds that client's later case behind them",
  () =>
    Effect.gen(function* () {
      const host = yield* Layer.build(InProcessCloudflare.layerHost);
      const clock = Context.get(host, InProcessCloudflare.HostClock);
      const readerRecords = makeRecords();
      const writerRecords = makeRecords();
      const readers = yield* release(host, readerRecords, false);
      const startedAt = yield* Clock.currentTimeMillis.pipe(Effect.provideContext(host));

      const { restarted, readerStates } = yield* Effect.gen(function* () {
        yield* saved("u-delete");
        yield* deleted("u-delete");

        yield* saved("u-expire");
        yield* expiredWorkflow("u-expire");
        const afterExpiry = yield* tagOf("u-expire");
        yield* openCase("u-expire");

        yield* openCase("u-control");

        yield* clock.advanceTo({ at: DateTime.addDuration(DateTime.makeUnsafe(startedAt), pastFirstRetry) });

        const states = yield* Effect.all([tagOf("u-delete"), tagOf("u-expire"), tagOf("u-control")], {
          concurrency: 1,
        });

        return { restarted: afterExpiry, readerStates: states };
      }).pipe(Effect.provideContext(readers));

      const heldDeletion = [...runsOf(readerRecords, "u-delete")];
      const heldExpiry = [...runsOf(readerRecords, "u-expire")];
      const heldErases = readerRecords.erases["u-expire"] ?? 0;
      const control = runsOf(readerRecords, "u-control");
      const controlErases = readerRecords.erases["u-control"] ?? 0;
      const readerRunsAtRestart = readerRunCount(readerRecords);

      const writer = yield* release(host, writerRecords, true);
      yield* Context.get(host, InProcessCloudflare.HostProcess).restart;
      yield* clock.advanceBy({ duration: handOnWindow });

      const writerStates = yield* Effect.all([tagOf("u-delete"), tagOf("u-expire")], { concurrency: 1 }).pipe(
        Effect.provideContext(writer),
      );

      expect({
        restarted,
        heldDeletion: { retried: heldDeletion.length >= 3, runs: Array.dedupe(outcomesOf(heldDeletion)) },
        heldExpiry: { erases: heldErases, runs: Array.dedupe(outcomesOf(heldExpiry)) },
        control: { erases: controlErases, runs: outcomesOf(control) },
        readerStates,
        rebooted: readerRunCount(readerRecords) === readerRunsAtRestart,
        handedDeletion: {
          erases: writerRecords.erases["u-delete"] ?? 0,
          runs: outcomesOf(runsOf(writerRecords, "u-delete")),
        },
        handedExpiry: {
          erases: writerRecords.erases["u-expire"] ?? 0,
          runs: outcomesOf(runsOf(writerRecords, "u-expire")),
        },
        writerStates,
      }).toStrictEqual({
        restarted: "NotStarted",
        heldDeletion: { retried: true, runs: ["AccountDeletionRequested 2: died"] },
        heldExpiry: { erases: 0, runs: ["WorkflowExpired 2: died"] },
        control: { erases: 1, runs: ["AccountCaseExpired 7: ok"] },
        readerStates: ["Deleted", "Expired", "NotStarted"],
        rebooted: true,
        handedDeletion: { erases: 0, runs: ["AccountDeletionRequested 2: writer-acknowledged"] },
        handedExpiry: { erases: 1, runs: ["WorkflowExpired 2: writer-acknowledged", "AccountCaseExpired 9: ok"] },
        writerStates: ["Deleted", "NotStarted"],
      });
    }).pipe(Effect.scoped),
);
