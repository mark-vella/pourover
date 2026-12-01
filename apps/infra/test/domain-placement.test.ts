import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as TestCore from "@alchemy.run/test/Core";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import { cloudflareDomainProviders } from "../src/providers.ts";
import PlacementEuWorker from "./domain-placement/eu/worker.ts";
import { makeEvidence } from "./domain-placement/Evidence.ts";
import PlacementIgnoredEuWorker from "./domain-placement/ignored/worker.ts";
import { listedObjects, readInventory, requireTargetsGone } from "./domain-placement/Inventory.ts";
import { alchemyTelemetryOff, requireAbsent, runOwned } from "./domain-placement/Lifecycle.ts";
import type { NativeObservation } from "./domain-placement/NativeObservation.ts";
import { type Entry, STACK, STAGE, placement } from "./domain-placement/PlacementStack.ts";
import {
  classesOf,
  increment,
  observationsAt,
  observedUntil,
  servingPhase,
  settledSnapshot,
  snapshotAt,
  touchingEcho,
  watching,
} from "./domain-placement/Probe.ts";
import { EU_FINAL, euRecoveryViolations, idsOf } from "./domain-placement/Recovery.ts";
import PlacementUnrestrictedWorker from "./domain-placement/unrestricted/worker.ts";
import { hostedClasses } from "./local/domain-jurisdiction/model.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const encodeEvidence = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

/**
 * The work deploys four times; the measured run took 2 min 10 s. The test's timeout leaves 2 minutes past this budget
 * for the baseline and the measured 16-second destroy and verify.
 */
const WORK_BUDGET = Duration.minutes(23);

const COUNTER = "c-1";

const FRESH = "c-3";

const options = { providers: cloudflareDomainProviders, state: Alchemy.localState(), stage: STAGE };

const { test, deploy, destroy } = Test.make(options);

const census = TestCore.withProviders(readInventory(STACK, STAGE), options, STACK);

const allClasses = [...hostedClasses].sort();

const inPhase = (observations: ReadonlyArray<NativeObservation>, phase: string) =>
  Array.filter(observations, (o) => o.phase === phase);

test(
  "the same Worker, classes and keys keep EU state apart from unrestricted state across EU, unrestricted, EU",
  Effect.gen(function* () {
    const { ledger, note } = yield* makeEvidence();

    const scripts = yield* Ref.make<ReadonlyArray<string>>([]);
    const namespaces = yield* Ref.make<ReadonlyArray<string>>([]);
    const evidencePath = yield* Config.String("E2_EVIDENCE_PATH");
    const fs = yield* FileSystem.FileSystem;

    const writeEvidence = Effect.fnUntraced(function* (summary: {
      readonly work: boolean;
      readonly cleanup: boolean;
      readonly verify: boolean;
    }) {
      const entries = yield* Ref.get(ledger);
      const evidence = yield* Effect.orDie(encodeEvidence({ summary, ledger: entries }));

      yield* fs.writeFileString(evidencePath, evidence);
    });

    const deployed = Effect.fnUntraced(function* (entry: Entry, phase: string) {
      yield* note("deploy", { phase });
      const output = yield* deploy(placement(entry, phase));
      const capability = output.capability;

      yield* Ref.update(scripts, (all) => Array.dedupe([...all, output.script]));
      yield* servingPhase(output.url, capability, phase);
      const deployedCensus = yield* census;

      yield* Ref.set(
        namespaces,
        Array.map(deployedCensus.inventory.namespaces, ({ id }) => id),
      );
      yield* note("deployed", { phase, script: output.script, census: deployedCensus.inventory });

      return output;
    });

    const recordListedObjects = Effect.fnUntraced(function* (phase: string) {
      const ids = yield* Ref.get(namespaces);

      const objects = yield* TestCore.withProviders(
        Effect.forEach(
          ids,
          (id) =>
            Effect.map(listedObjects(id), (entries) => ({
              namespace: id,
              objects: Array.map(entries, ({ id: objectId, hasStoredData }) => ({
                id: objectId,
                hasStoredData: hasStoredData ?? null,
              })),
            })),
          { concurrency: 1 },
        ),
        options,
        STACK,
      );

      yield* note("object-list", { phase, objects });
    });

    const work = Effect.gen(function* () {
      const eu = yield* deployed(PlacementEuWorker, "p1-eu");

      const first = yield* Effect.scoped(
        Effect.gen(function* () {
          const watch = yield* watching(eu.url, COUNTER);

          yield* watch.until(1);
          const receipt = yield* increment(eu.url, COUNTER, 2, "e2-first");

          // A view applies the deliveries it has in one step and pushes once, so wait for each change.
          yield* watch.until(2);
          yield* increment(eu.url, COUNTER, 3, "e2-second");
          yield* watch.until(3);
          const snapshot = yield* settledSnapshot(eu.url, COUNTER, EU_FINAL);
          const resent = yield* increment(eu.url, COUNTER, 2, "e2-first");
          const frames = yield* Ref.get(watch.seen);

          return { receipt, resent, snapshot, frames };
        }),
      );

      const afterEu = yield* observationsAt(eu.url, eu.capability);

      yield* note("observed", { phase: "p1-eu", first, observations: inPhase(afterEu, "p1-eu") });
      yield* recordListedObjects("p1-eu");

      expect(first.frames).toEqual([null, 2, 5]);
      expect(first.snapshot).toEqual(EU_FINAL);
      expect(first.resent).toEqual(first.receipt);
      expect(classesOf(afterEu, "p1-eu")).toEqual(allClasses);
      expect(Array.map(inPhase(afterEu, "p1-eu"), ({ jurisdiction }) => jurisdiction)).toEqual(
        Array.map(inPhase(afterEu, "p1-eu"), () => "eu"),
      );

      const unrestricted = yield* deployed(PlacementUnrestrictedWorker, "p2-unrestricted");

      const second = yield* Effect.scoped(
        Effect.gen(function* () {
          const before = yield* snapshotAt(unrestricted.url, COUNTER);
          const watch = yield* watching(unrestricted.url, COUNTER);

          yield* watch.until(1);
          yield* increment(unrestricted.url, COUNTER, 7, "e2-unrestricted");
          yield* watch.until(2);
          const resent = yield* increment(unrestricted.url, COUNTER, 2, "e2-first");

          yield* watch.until(3);

          const snapshot = yield* settledSnapshot(unrestricted.url, COUNTER, {
            view: 9,
            card: [7, 2],
            echo: 7,
            rings: 2,
          });

          const frames = yield* Ref.get(watch.seen);

          return { before, resent, snapshot, frames };
        }),
      );

      const afterUnrestricted = yield* observationsAt(unrestricted.url, unrestricted.capability);
      const euIds = idsOf(afterUnrestricted, "p1-eu");

      yield* note("observed", {
        phase: "p2-unrestricted",
        second,
        observations: inPhase(afterUnrestricted, "p2-unrestricted"),
      });
      yield* recordListedObjects("p2-unrestricted");

      expect(second.before).toEqual({ view: 0, card: [], echo: 0, rings: 0 });
      expect(second.frames).toEqual([null, 7, 9]);
      expect(second.resent).not.toEqual(first.receipt);
      expect(second.snapshot).toEqual({ view: 9, card: [7, 2], echo: 7, rings: 2 });
      expect(classesOf(afterUnrestricted, "p2-unrestricted")).toEqual(allClasses);
      expect(
        Array.filter(
          inPhase(afterUnrestricted, "p2-unrestricted"),
          (o) => o.jurisdiction !== null || euIds.get(`${o.className}|${o.key}`) === o.id,
        ),
      ).toEqual([]);

      const again = yield* deployed(PlacementEuWorker, "p3-eu");

      const third = yield* Effect.scoped(
        Effect.gen(function* () {
          const watch = yield* watching(again.url, COUNTER);

          yield* watch.until(1);
          const opened = yield* Ref.get(watch.seen);
          const echoed = yield* touchingEcho(again.url, COUNTER);
          const snapshot = yield* snapshotAt(again.url, COUNTER);
          const resent = yield* increment(again.url, COUNTER, 2, "e2-first");

          yield* increment(again.url, COUNTER, 1, "e2-third");
          yield* increment(again.url, FRESH, 4, "e2-fresh");
          yield* watch.until(2);
          const pushed = yield* settledSnapshot(again.url, COUNTER, { view: 6, card: [2, 3, 1], echo: 2, rings: 3 });
          const frames = yield* Ref.get(watch.seen);

          yield* settledSnapshot(again.url, FRESH, { view: 4, card: [4], echo: 4, rings: 1 });

          return { firstFrame: opened[0], echoed, snapshot, resent, pushed, frames };
        }),
      );

      const recoveryOf = (all: ReadonlyArray<NativeObservation>) =>
        euRecoveryViolations(
          { receipt: first.receipt, ids: euIds },
          { ...third, receipt: third.resent, observations: inPhase(all, "p3-eu") },
        );

      const afterAgain = yield* observedUntil(again.url, again.capability, (all) => recoveryOf(all).length === 0);
      const recovered = recoveryOf(afterAgain);

      yield* note("observed", {
        phase: "p3-eu",
        third: { ...third, firstFrame: third.firstFrame ?? null },
        recovered,
        observations: inPhase(afterAgain, "p3-eu"),
      });
      yield* recordListedObjects("p3-eu");

      expect(third.echoed).toBe(2);
      expect(recovered).toEqual([]);
      expect(third.frames).toEqual([5, 6]);
      expect(third.pushed).toEqual({ view: 6, card: [2, 3, 1], echo: 2, rings: 3 });
      expect(classesOf(afterAgain, "p3-eu")).toEqual(allClasses);

      const ignored = yield* deployed(PlacementIgnoredEuWorker, "p4-ignored");

      const fourth = yield* Effect.scoped(
        Effect.gen(function* () {
          const watch = yield* watching(ignored.url, COUNTER);

          yield* watch.until(1);
          const opened = yield* Ref.get(watch.seen);
          const snapshot = yield* snapshotAt(ignored.url, COUNTER);
          const resent = yield* increment(ignored.url, COUNTER, 2, "e2-first");

          return { firstFrame: opened[0], snapshot, resent };
        }),
      );

      const afterIgnored = yield* observationsAt(ignored.url, ignored.capability);

      const ignoredViolations = euRecoveryViolations(
        { receipt: first.receipt, ids: euIds },
        { ...fourth, receipt: fourth.resent, observations: inPhase(afterIgnored, "p4-ignored") },
      );

      yield* note("observed", {
        phase: "p4-ignored",
        fourth: { ...fourth, firstFrame: fourth.firstFrame ?? null },
        ignoredViolations,
        observations: inPhase(afterIgnored, "p4-ignored"),
      });
      yield* recordListedObjects("p4-ignored");

      expect(fourth.firstFrame).toBe(9);
      expect(fourth.snapshot).toEqual({ view: 9, card: [7, 2], echo: 7, rings: 2 });
      expect(fourth.resent).toEqual(second.resent);
      const ignoredSnapshot = yield* Effect.orDie(encodeJson({ view: 9, card: [7, 2], echo: 7, rings: 2 }));
      const resentReceipt = yield* Effect.orDie(encodeJson(second.resent));

      expect(ignoredViolations.slice(0, 3)).toEqual([
        "first frame 9",
        `snapshot ${ignoredSnapshot}`,
        `receipt ${resentReceipt}`,
      ]);
      expect(inPhase(afterIgnored, "p4-ignored").length).toBeGreaterThan(0);
      expect(Array.every(inPhase(afterIgnored, "p4-ignored"), ({ jurisdiction }) => jurisdiction === null)).toBe(true);

      return "placed";
    });

    const verify = Effect.gen(function* () {
      const after = yield* requireAbsent(
        Effect.map(census, ({ inventory }) => inventory),
        "",
      );

      const ownedScripts = yield* Ref.get(scripts);
      const ownedNamespaces = yield* Ref.get(namespaces);
      const targets = yield* TestCore.withProviders(requireTargetsGone(ownedScripts, ownedNamespaces), options, STACK);

      yield* note("verified", { after, targets });

      return after;
    });

    const outcome = yield* Effect.exit(
      runOwned({
        baseline: Effect.tap(
          Effect.andThen(
            alchemyTelemetryOff,
            requireAbsent(
              Effect.map(census, ({ inventory }) => inventory),
              "",
            ),
          ),
          (baseline) => note("baseline", { baseline }),
        ),
        started: note("started"),
        work,
        budget: WORK_BUDGET,
        destroy: Effect.andThen(note("destroy"), destroy(placement(PlacementEuWorker, "cleanup"))),
        verify,
        evidence: (exits) =>
          writeEvidence({
            work: Exit.isSuccess(exits.work),
            cleanup: Exit.isSuccess(exits.cleanup),
            verify: Exit.isSuccess(exits.verify),
          }),
      }),
    );

    if (Exit.isFailure(outcome)) {
      const entries = yield* Ref.get(ledger);
      const failed = yield* Effect.orDie(encodeEvidence({ ledger: entries }));

      yield* fs.writeFileString(`${evidencePath}.failed.json`, failed).pipe(Effect.ignore);
    }

    yield* outcome;
  }),
  { timeout: 1_500_000 },
);
