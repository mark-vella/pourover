import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import type * as Scope from "effect/Scope";

import { describe, expect, it } from "@effect/vitest";

import { fastDriverOver, fastWorld } from "@pourover/backend/test/scenarios/fastDriver";
import { freshRecords, recordsOf, users } from "@pourover/backend/test/scenarios/retention/RetentionWorld";
import { ScenarioDriver } from "@pourover/backend/test/scenarios/ScenarioDriver";
import { CaseErasureResult } from "@pourover/onboarding/Client/CaseStore.external";
import { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import { UserId } from "@pourover/onboarding/UserId";

import * as ScenarioWorker from "../scenarios/case-retention/scenarioWorker.ts";
import * as FullDriver from "../scenarios/fullDriver.ts";

/** A made-up origin: every request the full driver sends here is served by the fixture's routes in this process. */
const origin = "http://scenario-fixture.test";

/**
 * An `HttpClient` that hands each request to `handler` in this process, through the same Web `Request` and `Response`
 * a Worker's `fetch` sees, so the full driver's paths and codecs meet the fixture's routes without workerd.
 */
const inProcessHttp = <E>(
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, HttpServerRequest.HttpServerRequest | Scope.Scope>,
) =>
  HttpClient.make((request, url) =>
    Effect.gen(function* () {
      const { body } = request;
      const bytes = Predicate.isTagged(body, "Uint8Array") ? body : undefined;
      const contentType = bytes === undefined ? {} : { "content-type": bytes.contentType };

      const web = new Request(url, {
        method: request.method,
        headers: { ...request.headers, ...contentType },
        body: bytes === undefined ? null : bytes.body.slice(),
      });

      const response = yield* handler.pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(web)),
        Effect.scoped,
        Effect.orDie,
      );

      return HttpClientResponse.fromWeb(request, HttpServerResponse.toWeb(response));
    }),
  );

const as = (userId: string) => ({ headers: { cookie: `session=${userId}` } });

const profile = { displayName: "Sam", countryCode: "MT" } as const;

describe("the full scenario driver against the fixture's routes, in process", () => {
  it.effect(
    "reads the world's state, records, residue and answers through the routes as the fast driver reads them directly",
    () =>
      Effect.gen(function* () {
        const userId = users.drift;
        const held = users.driftHeld;
        const neverWrote = "u-sc-drift-v0";
        const target = UserId.make(userId);
        const records = freshRecords();

        const world = yield* Layer.build(fastWorld(records, "faults"));
        const scenario = yield* ScenarioWorker.scenarioRoutes(records).pipe(Effect.provideContext(world));
        const fastContext = yield* Layer.build(fastDriverOver(records)).pipe(Effect.provideContext(world));
        const fast = Context.get(fastContext, ScenarioDriver);

        const fullContext = yield* Layer.build(
          FullDriver.fullDriver(origin).pipe(
            Layer.provide(Layer.succeed(HttpClient.HttpClient, inProcessHttp(scenario.fetch))),
          ),
        ).pipe(Effect.provideContext(world));

        const full = Context.get(fullContext, ScenarioDriver);

        // The client's steps travel through the full driver's Api client and the fixture's default route.
        yield* full.api.SaveProfile({ userId: target, profile }, as(userId));
        yield* fast.settle;
        yield* full.api.AcceptTerms({ userId: target }, as(userId));

        // The faults world mails the 12-hour reminder 2 seconds after the last step, so the records hold a mail.
        yield* fast.until({
          read: fast.records({ userId }),
          done: (record) => record.mail.length > 0,
          within: "20 seconds",
        });

        yield* full.api.Submit({ userId: target }, as(userId));

        const opened = yield* fast.until({
          read: fast.state({ userId }),
          done: (state) =>
            Predicate.isTagged(state, "Finishing") && Predicate.isTagged(state.accountWrite, "ResolutionRequired"),
          within: "20 seconds",
        });

        // A Finishing state holds DateTimes, which only the JSON codec decodes.
        const openedOverHttp = yield* full.state({ userId });

        yield* fast.until({
          read: fast.state({ userId }),
          done: Predicate.isTagged("NotStarted"),
          within: "40 seconds",
        });

        yield* fast.until({
          read: fast.records({ userId }),
          done: (record) => Array.some(record.runs, (run) => run.policy === "CaseErasure" && run.acknowledged),
          within: "20 seconds",
        });

        const recordedOverHttp = yield* full.records({ userId });
        // Compared at once: the world goes on writing to the arrays it records.
        expect(recordedOverHttp).toStrictEqual(recordsOf(records, userId));
        const retried = yield* full.retry({ userId });
        const left = yield* full.residue({ userId, through: 8 });
        const releasedBefore = records.released.has(userId);
        yield* full.release({ userId });
        const releasedAfter = records.released.has(userId);

        yield* full.deliverToVersionZero({ userId: neverWrote });

        yield* fast.until({
          read: fast.records({ userId: neverWrote }),
          done: (record) => Array.some(record.runs, (run) => run.policy === "CaseErasure" && run.acknowledged),
          within: "20 seconds",
        });

        const behind = yield* full.eraseVersionZero({ userId: neverWrote });
        const stateOverHttp = yield* full.state({ userId });
        const state = yield* fast.state({ userId });

        // The held user's Reminders run waits for its release, so its inbox keeps the rows of seqs 1 and 2: a residue
        // through 1 purges one row, and a route that read one seq further would purge both.
        yield* full.api.SaveProfile({ userId: UserId.make(held), profile }, as(held));
        yield* fast.settle;
        yield* full.api.AcceptTerms({ userId: UserId.make(held) }, as(held));
        yield* fast.settle;
        const heldLeft = yield* full.residue({ userId: held, through: 1 });
        yield* full.release({ userId: held });

        // Released, the held run ends, so the test ends with no work in flight.
        yield* fast.until({
          read: fast.records({ userId: held }),
          done: (record) => Array.every(record.runs, (run) => run.outcome !== "running"),
          within: "20 seconds",
        });

        expect({ opened: openedOverHttp, state: stateOverHttp }).toStrictEqual({ opened, state });

        const purgedOf = (reminders: number) =>
          Array.map(
            [
              "AccountWrite",
              "Reminders",
              "ReminderDelivery",
              "AccountCaseRetention",
              "AccountCaseAlerts",
              "CaseErasure",
            ],
            (policy) => ({ policy, purged: policy === "Reminders" ? reminders : 0 }),
          );

        const answered = {
          // Every field holds data, so the comparison above compares values, not two empty arrays.
          filled: Record.map(recordedOverHttp, (entries) => entries.length > 0),
          mailed: Array.map(recordedOverHttp.mail, (entry) => entry.stage),
          opened: [openedOverHttp._tag, Predicate.isTagged(openedOverHttp, "Finishing") && openedOverHttp.profile],
          erased: Array.map(recordedOverHttp.erasures, (entry) => entry.call)[0],
          retried,
          residue: left,
          heldResidue: heldLeft,
          released: [releasedBefore, releasedAfter],
          behind,
          state: stateOverHttp,
        };

        expect(answered).toStrictEqual({
          filled: {
            alerts: true,
            erasures: true,
            stored: true,
            runs: true,
            writes: true,
            mail: true,
            armedExpiries: true,
          },
          mailed: ["12h"],
          opened: ["Finishing", profile],
          erased: "eraseHistory",
          retried: "MaintenanceTargetMissing",
          residue: purgedOf(0),
          heldResidue: purgedOf(1),
          released: [false, true],
          behind: CaseErasureResult.cases.Behind.make({ version: 0 }),
          state: ClientOnboardingState.cases.NotStarted.make({ reminders: "active" }),
        });
      }).pipe(Effect.scoped),
  );
});
