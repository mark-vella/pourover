import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import type * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import type * as Types from "effect/Types";

import * as Domain from "@alchemy.run/domain";
import * as TestCore from "@alchemy.run/test/Core";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import { caseOf } from "@pourover/onboarding/Client/ClientOnboardingState";
import { CLIENT_MAINTENANCE_REAPPLY_PATH, ReapplyAnswer } from "@pourover/onboarding/ClientMaintenanceReapply";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { UserId } from "@pourover/onboarding/UserId";

import { cloudflareDomainProviders } from "../src/providers.ts";
import { DrillEntry, Placed } from "./account-case-retention/DrillLog.ts";
import * as DrillStack from "./account-case-retention/DrillStack.ts";
import { caseTimings, drillProfile } from "./account-case-retention/worker.ts";
import { makeEvidence } from "./domain-placement/Evidence.ts";
import { readInventory, requireTargetsGone } from "./domain-placement/Inventory.ts";
import * as Lifecycle from "./domain-placement/Lifecycle.ts";

const CASE_USER = "u-u8-case";

const REMINDED_USER = "u-u8-remind";

/**
 * Duration bounding the drill work; the waits inside are bounded at 720 s together, the measured deploy took 29 s,
 * and the test timeout leaves 2 minutes past this budget for baseline, destroy, and verify.
 */
const WORK_BUDGET = Duration.minutes(15);

const options = { providers: cloudflareDomainProviders, state: Alchemy.localState(), stage: DrillStack.STAGE };

const { test, deploy, destroy } = Test.make(options);

const census = TestCore.withProviders(
  Effect.map(readInventory(DrillStack.STACK, DrillStack.STAGE), (result) => result.inventory),
  options,
  DrillStack.STACK,
);

/** Returns the Durable Object class suffix from a namespace named `<script>_<class>`. */
const classOf = (namespace: { readonly name: string; readonly script: string | null }) =>
  namespace.script !== null && Function.pipe(namespace.name, String.startsWith(`${namespace.script}_`))
    ? Function.pipe(namespace.name, String.slice(namespace.script.length + 1))
    : namespace.name;

/**
 * Returns whether an HTTP error is a fresh Worker cold-start 404, 5xx, or transport error before edge convergence
 * (`@alchemy.run/test/src/Http.ts:13-35`).
 */
const isColdStart = (error: HttpClientError.HttpClientError) =>
  Predicate.isTagged(error.reason, "TransportError") ||
  (error.response !== undefined && (error.response.status === 404 || error.response.status >= 500));

const untilWarm = (times: number) => ({ while: isColdStart, schedule: Schedule.spaced("1 second"), times });

/** Builds a cookie header carrying the redacted drill capability (`effect/src/http/Headers.ts:503-511`). */
const drillCookie = (capability: Redacted.Redacted, userId?: string) => {
  const session = Array.map(Array.fromNullishOr(userId), (id) => `session=${id}`);

  return Array.join([...session, `drill=${Redacted.value(capability)}`], "; ");
};

const drillLog = (url: string, capability: Redacted.Redacted) =>
  HttpClient.execute(
    HttpClientRequest.get(`${url}/drill/log`).pipe(HttpClientRequest.setHeader("cookie", drillCookie(capability))),
  ).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.retry(untilWarm(60)),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.Array(DrillEntry))),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
  );

const clientFor = Effect.fnUntraced(function* (
  url: string,
  auth: { readonly userId: string; readonly capability: Redacted.Redacted },
) {
  const http = yield* HttpClient.HttpClient;

  const withCookie = HttpClient.mapRequest(
    http,
    HttpClientRequest.setHeader("cookie", drillCookie(auth.capability, auth.userId)),
  );

  const protocol = yield* Domain.protocolHttp(url).pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, withCookie)),
    Layer.build,
  );

  return yield* Effect.provideContext(ClientOnboardingApi.client, protocol);
});

const untilServed = {
  while: Predicate.isTagged("RpcClientError"),
  schedule: Schedule.spaced("1 second"),
  times: 60,
} as const;

const encodeEvidence = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

const reapply = (ingress: string, target: { readonly key: Redacted.Redacted; readonly userId: string }) =>
  HttpClient.execute(
    HttpClientRequest.post(`${ingress}${CLIENT_MAINTENANCE_REAPPLY_PATH}`).pipe(
      HttpClientRequest.bearerToken(target.key),
      HttpClientRequest.bodyJsonUnsafe({ target: target.userId }),
    ),
  ).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.retry(untilWarm(30)),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(ReapplyAnswer)),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
  );

const ofUser = <Tag extends DrillEntry["_tag"]>(
  entries: ReadonlyArray<DrillEntry>,
  filter: { readonly tag: Tag; readonly userId: string },
) =>
  Array.filter(
    entries,
    (entry): entry is Types.ExtractTag<DrillEntry, Tag> =>
      Predicate.isTagged(entry, filter.tag) && Predicate.hasProperty(entry, "userId") && entry.userId === filter.userId,
  );

const placedOf = (entries: ReadonlyArray<DrillEntry>) => Array.filter(entries, Schema.is(Placed));

const placementOf = (entries: ReadonlyArray<DrillEntry>) => {
  const placed = placedOf(entries);

  const classes = Function.pipe(
    placed,
    Array.map((entry) => entry.className),
    Array.dedupe,
    Array.sort(Order.String),
  );

  return Array.map(classes, (className) => {
    const where = Function.pipe(
      placed,
      Array.filter((entry) => entry.className === className),
      Array.map((entry) => (entry.inObject ? (entry.jurisdiction ?? "unrestricted") : "outside")),
      Array.dedupe,
    );

    return `${className} ${Array.join(where, ",")}`;
  });
};

/** Duration slack bounding alert delivery past its timer under normal scheduling. */
const ALERT_SLACK = Duration.seconds(10);

const alertFloor = new Map([
  ["review", caseTimings.review],
  ["final-notice", caseTimings.finalNotice],
  ["expired", caseTimings.expiry],
]);

const erasureOutcome = (result: Schema.Json) =>
  Option.firstSomeOf([
    Function.pipe(
      result,
      Schema.decodeUnknownOption(
        Schema.Struct({
          counts: Schema.Struct({
            events: Schema.Int,
            receipts: Schema.Int,
            outbox: Schema.Int,
            scheduled: Schema.Int,
          }),
        }),
      ),
      Option.map((decoded) => ({ counts: decoded.counts })),
    ),
    Function.pipe(
      result,
      Schema.decodeUnknownOption(Schema.Struct({ purged: Schema.Int })),
      Option.map((decoded) => ({ purged: decoded.purged })),
    ),
    Function.pipe(
      result,
      Schema.decodeUnknownOption(Schema.TaggedStruct("Erased", { inputs: Schema.Int })),
      Option.map((decoded) => ({ inputs: decoded.inputs })),
    ),
    Function.pipe(
      result,
      Schema.decodeUnknownOption(Schema.Struct({ before: Schema.Int, after: Schema.Int })),
      Option.map((seeded) => ({ seeded })),
    ),
  ]).pipe(Option.getOrElse(() => ({ other: result })));

test(
  "a case opened on Cloudflare is reviewed, warned and expired on time, erased in the EU, restarted and reapplied",
  Effect.gen(function* () {
    const { ledger, note } = yield* makeEvidence();
    const scripts = yield* Ref.make<ReadonlyArray<string>>([]);
    const namespaces = yield* Ref.make<ReadonlyArray<string>>([]);
    const evidencePath = yield* Config.String("U8_EVIDENCE_PATH");
    const fs = yield* FileSystem.FileSystem;

    const work = Effect.gen(function* () {
      yield* note("deploy");
      const output = yield* deploy(DrillStack.drill);
      const { url, ingress, capability, maintenanceKey } = output;

      yield* Ref.set(scripts, [output.onboardingScript, output.ingressScript]);
      const deployed = yield* census;

      yield* Ref.set(
        namespaces,
        Array.map(deployed.namespaces, (namespace) => namespace.id),
      );
      yield* note("deployed", { scripts: [output.onboardingScript, output.ingressScript], census: deployed });

      yield* drillLog(url, capability);
      const client = yield* clientFor(url, { userId: CASE_USER, capability });
      const reminded = yield* clientFor(url, { userId: REMINDED_USER, capability });
      const target = UserId.make(CASE_USER);

      yield* client.StopReminders({ userId: target }).pipe(Effect.retry(untilServed));
      yield* client.SaveProfile({ userId: target, profile: drillProfile });
      yield* client.AcceptTerms({ userId: target });
      yield* client.Submit({ userId: target });
      yield* reminded.StartOnboarding({ userId: UserId.make(REMINDED_USER) }).pipe(Effect.retry(untilServed));
      yield* note("submitted");

      const openedState = yield* client.ClientProgress.get(target).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("500 millis"),
          until: (state) => state !== null && Option.isSome(caseOf(state)),
        }),
        Effect.timeout("60 seconds"),
      );

      const opened = yield* Effect.fromOption(openedState === null ? Option.none() : caseOf(openedState));

      const viewProfileBefore = Predicate.isTagged(openedState, "Finishing")
        ? { displayName: openedState.profile.displayName, countryCode: openedState.profile.countryCode }
        : (openedState?._tag ?? null);

      yield* note("opened", { openedAt: DateTime.formatIso(opened.openedAt), openedSeq: opened.openedSeq });

      const erased = yield* client.ClientProgress.get(target).pipe(
        Effect.repeat({ schedule: Schedule.spaced("1 second"), until: Predicate.isTagged("NotStarted") }),
        Effect.timeout("150 seconds"),
      );

      yield* note("erased");
      const afterErase = yield* drillLog(url, capability);
      const restarted = yield* client.StartOnboarding({ userId: target });

      const state = yield* client.ClientProgress.get(target, {
        atLeast: { stream: restarted.stream, version: restarted.version },
      });

      const answer = yield* reapply(ingress, { key: maintenanceKey, userId: CASE_USER });
      const afterReapply = yield* client.ClientProgress.get(target);

      yield* note("reapplied", {
        version: answer.version,
        reapplied: Array.map(answer.reapplied, (entry) => ({
          through: entry.through,
          mode: Predicate.isTagged(entry, "Case") ? entry.mode : entry._tag,
          recordedAt: DateTime.formatIso(entry.recordedAt),
          result: entry.result._tag,
        })),
      });

      const entries = yield* drillLog(url, capability).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (logged) =>
            Array.some(placedOf(logged), (entry) => entry.className === "Onboarding.ReminderDeliveryPolicy"),
        }),
        Effect.timeout("4 minutes"),
      );

      const openedAt = DateTime.toEpochMillis(opened.openedAt);

      const alerts = Array.map(ofUser(afterErase, { tag: "Alerted", userId: CASE_USER }), (entry) => ({
        stage: entry.stage,
        afterOpen: entry.at - openedAt,
      }));

      const onTime = Array.map(alerts, (alert) => {
        const floor = Duration.toMillis(alertFloor.get(alert.stage) ?? Duration.infinity);

        return `${alert.stage} ${alert.afterOpen >= floor && alert.afterOpen < floor + Duration.toMillis(ALERT_SLACK)}`;
      });

      const erasures = Array.map(ofUser(entries, { tag: "Erased", userId: CASE_USER }), (entry) => ({
        call: entry.call,
        ...erasureOutcome(entry.result),
      }));

      const stored = ofUser(entries, { tag: "Stored", userId: CASE_USER });

      const viewScans = Function.pipe(
        ofUser(entries, { tag: "Scanned", userId: CASE_USER }),
        Array.filter((entry) => Array.isReadonlyArrayNonEmpty(entry.seqs)),
        Array.map((entry) => `${Math.max(...entry.seqs)} ${entry.holdingProfile.length > 0}`),
        Array.dedupe,
      );

      const snapshot = (command: string) =>
        Function.pipe(
          stored,
          Array.filter((row) => row.command === command),
          Array.map((row) => ({
            version: row.version,
            events: row.events,
            receipts: row.receipts,
            scheduled: row.scheduled,
          })),
        );

      const classes = Function.pipe(deployed.namespaces, Array.map(classOf), Array.sort(Order.String));

      const placed = placedOf(entries);

      const placedClasses = Function.pipe(
        placed,
        Array.map((entry) => entry.className),
        Array.dedupe,
        Array.sort(Order.String),
      );

      yield* note("observed", {
        openedAt: DateTime.formatIso(opened.openedAt),
        alerts,
        onTime,
        erasures,
        stored,
        scans: ofUser(entries, { tag: "Scanned", userId: CASE_USER }),
        placed,
        classes,
        erased: erased?._tag ?? null,
        restarted: [restarted.reply.state, restarted.reply.next],
        state: state?._tag ?? null,
        afterReapply: afterReapply?._tag ?? null,
      });

      const idsNamed = Function.pipe(
        placed,
        Array.filter((entry) => entry.className !== "CaseErasureLedger"),
        Array.every((entry) => entry.idName === `${entry.className}/${entry.key}`),
      );

      expect({ classes, placedClasses }).toStrictEqual({
        classes: DrillStack.declaredClasses,
        placedClasses: DrillStack.hostedClasses,
      });

      expect({
        viewProfileBefore,
        erased: Predicate.isTagged(erased, "NotStarted") ? erased.reminders : (erased?._tag ?? null),
        alerted: Array.map(alerts, (alert) => alert.stage),
        onTime,
        erasures,
        viewHoldsProfile: Array.dropWhile(viewScans, (scan) => !Function.pipe(scan, String.startsWith("8 "))),
        beforeExpiry: Array.map(snapshot("ExpireAccountCase"), (row) => row.scheduled),
        confirmed: snapshot("ConfirmCaseErased"),
        restarted: [restarted.reply.state, restarted.reply.next],
        state: Predicate.isTagged(state, "NeedsProfile")
          ? { reminders: state.reminders, generation: state.generation }
          : (state?._tag ?? null),
        atRestart: Array.map(snapshot("StartOnboarding"), (row) => ({
          version: row.version,
          events: row.events,
          scheduled: row.scheduled,
          receipts: Array.map(row.receipts, (receipt) => receipt.version),
        })),
        reapplied: {
          version: answer.version,
          reapplied: Array.map(answer.reapplied, (entry) => ({
            through: entry.through,
            mode: Predicate.isTagged(entry, "Case") ? entry.mode : entry._tag,
            result: entry.result._tag,
            counts: Predicate.isTagged(entry.result, "Erased") ? entry.result.counts : null,
          })),
          confirmed: answer.confirmed ?? null,
        },
        afterReapply: afterReapply?._tag ?? null,
        placement: placementOf(entries),
        idsNamed,
      }).toStrictEqual({
        viewProfileBefore: { displayName: "Sam", countryCode: "MT" },
        erased: "stopped",
        alerted: ["review", "final-notice", "expired"],
        onTime: ["review true", "final-notice true", "expired true"],
        erasures: [
          { call: "eraseHistory", counts: { events: 8, receipts: 8, outbox: 0, scheduled: 9 } },
          { call: "purgeInbox AccountWrite", purged: 0 },
          { call: "purgeInbox Reminders", purged: 0 },
          { call: "purgeInbox ReminderDelivery", purged: 0 },
          { call: "purgeInbox AccountCaseRetention", purged: 0 },
          { call: "purgeInbox AccountCaseAlerts", purged: 0 },
          { call: "eraseView ClientProgress", inputs: 8 },
          { call: "seedView ClientProgress", seeded: { before: 10, after: 10 } },
          { call: "eraseHistory", counts: { events: 0, receipts: 0, outbox: 0, scheduled: 0 } },
          { call: "purgeInbox AccountWrite", purged: 0 },
          { call: "purgeInbox Reminders", purged: 0 },
          { call: "purgeInbox ReminderDelivery", purged: 0 },
          { call: "purgeInbox AccountCaseRetention", purged: 0 },
          { call: "purgeInbox AccountCaseAlerts", purged: 0 },
          { call: "eraseView ClientProgress", inputs: 0 },
        ],
        viewHoldsProfile: ["8 true", "9 false", "10 false"],
        beforeExpiry: [
          [
            "case-expire:5",
            "churn:2",
            "churn:3",
            "recheck:4",
            "remind:12h:2",
            "remind:12h:3",
            "remind:1m:2",
            "remind:1m:3",
            "remind:1w:2",
            "remind:1w:3",
          ],
        ],
        confirmed: [{ version: 8, events: [], receipts: [], scheduled: [] }],
        restarted: ["in-progress", ["profile"]],
        state: { reminders: "stopped", generation: 10 },
        atRestart: [{ version: 9, events: [9], receipts: [9], scheduled: [] }],
        reapplied: {
          version: { before: 10, after: 10 },
          reapplied: [
            {
              through: 8,
              mode: "unresolved",
              result: "Erased",
              counts: { events: 0, receipts: 0, outbox: 0, scheduled: 0, inbox: 0 },
            },
          ],
          confirmed: null,
        },
        afterReapply: "NeedsProfile",
        placement: [
          "CaseErasureLedger eu",
          "Onboarding.AccountCaseAlertsPolicy eu",
          "Onboarding.AccountCaseRetentionPolicy eu",
          "Onboarding.AccountWritePolicy eu",
          "Onboarding.CaseErasurePolicy eu",
          "Onboarding.ClientOnboardingAggregate eu",
          "Onboarding.ClientProgressView eu",
          "Onboarding.ReminderDeliveryPolicy eu",
          "Onboarding.RemindersPolicy eu",
        ],
        idsNamed: true,
      });

      return "retained";
    });

    const verify = Effect.gen(function* () {
      const after = yield* Lifecycle.requireAbsent(census, "");
      const ownedScripts = yield* Ref.get(scripts);
      const ownedNamespaces = yield* Ref.get(namespaces);

      const targets = yield* TestCore.withProviders(
        requireTargetsGone(ownedScripts, ownedNamespaces),
        options,
        DrillStack.STACK,
      );

      yield* note("verified", { after, targets });

      return after;
    });

    const outcome = yield* Lifecycle.runOwned({
      baseline: Effect.gen(function* () {
        yield* Lifecycle.alchemyTelemetryOff;
        const baseline = yield* Lifecycle.requireAbsent(census, "");
        yield* note("baseline", { baseline });

        return baseline;
      }),
      started: note("started"),
      work,
      budget: WORK_BUDGET,
      destroy: Effect.gen(function* () {
        yield* note("destroy");

        return yield* destroy(DrillStack.drill);
      }),
      verify,
      evidence: Effect.fnUntraced(function* (exits) {
        const entries = yield* Ref.get(ledger);

        const text = yield* encodeEvidence({
          summary: {
            work: Exit.isSuccess(exits.work),
            cleanup: Exit.isSuccess(exits.cleanup),
            verify: Exit.isSuccess(exits.verify),
          },
          ledger: entries,
        }).pipe(Effect.orDie);

        yield* fs.writeFileString(evidencePath, text);
      }),
    }).pipe(Effect.exit);

    if (Exit.isFailure(outcome)) {
      const entries = yield* Ref.get(ledger);
      const failed = yield* encodeEvidence({ ledger: entries }).pipe(Effect.orDie);

      yield* fs.writeFileString(`${evidencePath}.failed.json`, failed).pipe(Effect.ignore);
    }

    yield* outcome;
  }),
  { timeout: 1_020_000 },
);
