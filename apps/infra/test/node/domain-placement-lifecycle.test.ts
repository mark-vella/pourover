import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Function from "effect/Function";
import * as Logger from "effect/Logger";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";

import { assert, describe, expect, it } from "@effect/vitest";

import * as Inventory from "../domain-placement/Inventory.ts";
import * as Lifecycle from "../domain-placement/Lifecycle.ts";
import * as RetainedCanaries from "./retainedCanaries.ts";

class CloudDown extends Schema.TaggedError<CloudDown, { readonly brand: unique symbol }>()("CloudDown", {}) {}

class DeployFailed extends Schema.TaggedError<DeployFailed, { readonly brand: unique symbol }>()("DeployFailed", {}) {}

class DestroyFailed extends Schema.TaggedError<DestroyFailed, { readonly brand: unique symbol }>()(
  "DestroyFailed",
  {},
) {}

class DiskFull extends Schema.TaggedError<DiskFull, { readonly brand: unique symbol }>()("DiskFull", {}) {}

const PREFIX = "pvplacement-";

const BUDGET = Duration.minutes(5);

const fakeCloud = Effect.fnUntraced(function* (initial: ReadonlyArray<string>) {
  const scripts = yield* Ref.make<ReadonlyArray<string>>(initial);
  const calls = yield* Ref.make<ReadonlyArray<string>>([]);
  const call = (name: string) => Ref.update(calls, (all) => [...all, name]);

  const read: Effect.Effect<Lifecycle.Inventory> = Effect.map(Ref.get(scripts), (names) => ({
    scripts: names,
    namespaces: [],
    stateResources: [],
  }));

  return {
    scripts,
    calls,
    baseline: Lifecycle.requireAbsent(read, PREFIX),
    started: call("started"),
    deployPartial: call("deploy").pipe(
      Effect.andThen(Ref.update(scripts, (names) => [...names, `${PREFIX}e2placement-euprobe-abc`])),
      Effect.andThen(DeployFailed.make({})),
    ),
    destroy: call("destroy").pipe(
      Effect.andThen(
        Ref.update(scripts, (names) => Array.filter(names, (name) => !Function.pipe(name, String.startsWith(PREFIX)))),
      ),
    ),
    verify: Lifecycle.requireAbsent(read, PREFIX),
    evidence: () => call("evidence"),
    budget: BUDGET,
  };
});

const isOwnedRunFailed = Schema.is(Lifecycle.OwnedRunFailed);

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const ownedFailure = <A, R>(
  run: Effect.Effect<
    A,
    | Lifecycle.BaselineCollision
    | Lifecycle.OwnedRunFailed
    | Lifecycle.WorkOverBudget
    | CloudDown
    | DeployFailed
    | DestroyFailed
    | DiskFull,
    R
  >,
) => Effect.flip(run).pipe(Effect.filterOrElse(isOwnedRunFailed, (error) => Effect.die(error)));

const unrelated = ["pourover-gateway-dev-x1", "acme-api", "globex-app"];

describe("runOwned", () => {
  it.effect("a baseline collision deploys and destroys nothing", () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud([...unrelated, `${PREFIX}e2placement-euprobe-old`]);

      const exit = yield* Effect.exit(
        Lifecycle.runOwned({ ...cloud, work: cloud.deployPartial, baseline: cloud.baseline }),
      );

      const calls = yield* Ref.get(cloud.calls);
      const scripts = yield* Ref.get(cloud.scripts);

      expect(Exit.isFailure(exit) && exit.cause.pipe(globalThis.String, String.includes("BaselineCollision"))).toBe(
        true,
      );
      expect(calls).toEqual([]);
      expect(scripts).toEqual([...unrelated, `${PREFIX}e2placement-euprobe-old`]);
    }),
  );

  it.effect("a failed baseline read deploys and destroys nothing", () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud(unrelated);

      const exit = yield* Effect.exit(
        Lifecycle.runOwned({ ...cloud, baseline: CloudDown.make({}), work: cloud.deployPartial }),
      );

      const calls = yield* Ref.get(cloud.calls);
      const scripts = yield* Ref.get(cloud.scripts);

      expect(Exit.isFailure(exit) && exit.cause.pipe(globalThis.String, String.includes("CloudDown"))).toBe(true);
      expect(calls).toEqual([]);
      expect(scripts).toEqual(unrelated);
    }),
  );

  it.effect("a partial owned deploy is destroyed, and unrelated resources survive", () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud(unrelated);
      const error = yield* ownedFailure(Lifecycle.runOwned({ ...cloud, work: cloud.deployPartial }));
      const calls = yield* Ref.get(cloud.calls);
      const scripts = yield* Ref.get(cloud.scripts);

      expect(error.failed).toEqual(["work"]);
      expect(error.failures).toEqual([{ stage: "work", kind: "failure", known: null }]);
      expect(calls).toEqual(["started", "deploy", "destroy", "evidence"]);
      expect(scripts).toEqual(unrelated);
    }),
  );

  it.effect("keeps the work failure beside cleanup and verification failures", () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud(unrelated);

      const error = yield* ownedFailure(
        Lifecycle.runOwned({ ...cloud, work: cloud.deployPartial, destroy: DestroyFailed.make({}) }),
      );

      const scripts = yield* Ref.get(cloud.scripts);

      expect(error.failed).toEqual(["work", "cleanup", "verify"]);
      expect(error.failures).toEqual([
        { stage: "work", kind: "failure", known: null },
        { stage: "cleanup", kind: "failure", known: null },
        {
          stage: "verify",
          kind: "failure",
          known: Lifecycle.BaselineCollision.make({ owned: [`script:${PREFIX}e2placement-euprobe-abc`] }),
        },
      ]);
      expect(scripts).toEqual([...unrelated, `${PREFIX}e2placement-euprobe-abc`]);
    }),
  );

  it.effect("an evidence failure does not skip cleanup", () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud(unrelated);

      const error = yield* ownedFailure(
        Lifecycle.runOwned({
          ...cloud,
          work: cloud.deployPartial.pipe(Effect.orElseSucceed(() => "deployed")),
          evidence: () => DiskFull.make({}),
        }),
      );

      const calls = yield* Ref.get(cloud.calls);
      const scripts = yield* Ref.get(cloud.scripts);

      expect(error.failed).toEqual(["evidence"]);
      expect(error.failures).toEqual([{ stage: "evidence", kind: "failure", known: null }]);
      expect(calls).toEqual(["started", "deploy", "destroy"]);
      expect(scripts).toEqual(unrelated);
    }),
  );

  it.effect("succeeds with the work's value only when every step succeeded", () =>
    Effect.gen(function* () {
      const cloud = yield* fakeCloud(unrelated);
      const value = yield* Lifecycle.runOwned({ ...cloud, work: Effect.succeed("placed") });
      const calls = yield* Ref.get(cloud.calls);

      expect(value).toBe("placed");
      expect(calls).toEqual(["started", "destroy", "evidence"]);
    }),
  );

  it.effect("work that never completes fails as work at its budget, and is still destroyed and verified once", () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make<ReadonlyArray<string>>([]);
      const call = (name: string) => Ref.update(calls, (all) => [...all, name]);

      const fiber = yield* Lifecycle.runOwned({
        baseline: Effect.succeed(empty),
        started: call("started"),
        work: call("deploy").pipe(Effect.andThen(Effect.never)),
        destroy: call("destroy"),
        verify: Effect.as(call("verify"), empty),
        evidence: () => call("evidence"),
        budget: Duration.minutes(8),
      }).pipe(Effect.flip, Effect.forkChild);

      yield* TestClock.adjust(Duration.millis(479_999));
      const beforeBudget = yield* Ref.get(calls);

      yield* TestClock.adjust(Duration.millis(1));
      const error = yield* Fiber.join(fiber);
      const ran = yield* Ref.get(calls);

      expect(beforeBudget).toEqual(["started", "deploy"]);
      expect(error).toEqual(
        Lifecycle.OwnedRunFailed.make({
          failed: ["work"],
          failures: [
            { stage: "work", kind: "failure", known: Lifecycle.WorkOverBudget.make({ budgetMillis: 480_000 }) },
          ],
        }),
      );
      expect(ran).toEqual(["started", "deploy", "destroy", "verify", "evidence"]);
    }),
  );
});

class SpoofedInventoryFailed extends Schema.TaggedError<SpoofedInventoryFailed, { readonly brand: unique symbol }>()(
  "InventoryFailed",
  { route: Schema.String, reason: Schema.String, status: Schema.Null },
) {}

const CANARIES = ["e2-work-canary", "e2-cleanup-canary", "e2-verify-canary", "e2-evidence-canary", "e2-spoof-canary"];

const empty: Lifecycle.Inventory = { scripts: [], namespaces: [], stateResources: [] };

describe("owned-run failures", () => {
  it.effect("keep every failed stage and kind, and no opaque detail in the error, spans or logs", () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make<ReadonlyArray<string>>([]);
      const call = (name: string) => Ref.update(calls, (all) => [...all, name]);
      const spans: globalThis.Array<Tracer.NativeSpan> = [];
      const logs: globalThis.Array<unknown> = [];

      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);

          return span;
        },
      });

      const exit = yield* Lifecycle.runOwned({
        baseline: Effect.succeed(empty),
        started: call("started"),
        work: call("deploy").pipe(
          Effect.andThen(
            Effect.failCause(
              Cause.combine(
                // @effect-diagnostics-next-line globalErrorInEffectFailure:off -- a foreign Error is the case under test: its message is not enumerable.
                Cause.fail(new Error("e2-work-canary")),
                Cause.combine(
                  Cause.fail(SpoofedInventoryFailed.make({ route: "e2-spoof-canary", reason: "status", status: null })),
                  Cause.combine(
                    Cause.fail(
                      Inventory.InventoryFailed.make({ route: "/control/phase", reason: "status", status: 502 }),
                    ),
                    Cause.die("e2-work-canary"),
                  ),
                ),
              ),
            ),
          ),
          Effect.withSpan("foreign-work"),
        ),
        destroy: call("destroy").pipe(Effect.andThen(Effect.fail({ detail: "e2-cleanup-canary" }))),
        verify: call("verify").pipe(Effect.andThen(Effect.die(new Error("e2-verify-canary")))),
        evidence: () => call("evidence").pipe(Effect.andThen(Effect.fail("e2-evidence-canary"))),
        budget: BUDGET,
      }).pipe(
        Effect.withSpan("owned-run"),
        Effect.exit,
        Effect.provideService(Tracer.Tracer, tracer),
        Effect.provideService(
          Logger.CurrentLoggers,
          new Set([Logger.make((options) => logs.push({ message: options.message, cause: options.cause }))]),
        ),
      );

      assert(Exit.isFailure(exit));

      const error = Cause.squash(exit.cause);

      expect(error).toEqual(
        Lifecycle.OwnedRunFailed.make({
          failed: ["work", "cleanup", "verify", "evidence"],
          failures: [
            { stage: "work", kind: "failure", known: null },
            { stage: "work", kind: "failure", known: null },
            {
              stage: "work",
              kind: "failure",
              known: Inventory.InventoryFailed.make({ route: "/control/phase", reason: "status", status: 502 }),
            },
            { stage: "work", kind: "defect", known: null },
            { stage: "cleanup", kind: "failure", known: null },
            { stage: "verify", kind: "defect", known: null },
            { stage: "evidence", kind: "failure", known: null },
          ],
        }),
      );

      const ran = yield* Ref.get(calls);
      const errorText = yield* encodeJson(error);

      expect(ran).toEqual(["started", "deploy", "destroy", "verify", "evidence"]);
      expect(RetainedCanaries.retainedCanaries(error, CANARIES)).toEqual([]);
      expect(RetainedCanaries.retainedCanaries(errorText, CANARIES)).toEqual([]);
      expect(logs).toEqual([]);

      const ended = (spanName: string) =>
        Array.flatMap(spans, (span) =>
          span.name === spanName
            ? [{ name: span.name, attributes: span.attributes, events: span.events, status: span.status }]
            : [],
        );

      expect(RetainedCanaries.retainedCanaries(ended("owned-run"), CANARIES)).toEqual([]);
      expect(RetainedCanaries.retainedCanaries(ended("foreign-work"), CANARIES)).toEqual([
        "e2-spoof-canary",
        "e2-work-canary",
      ]);
    }),
  );

  it.effect("keep an interrupted work stage as an interruption, and still clean up", () =>
    Effect.gen(function* () {
      const calls = yield* Ref.make<ReadonlyArray<string>>([]);
      const call = (name: string) => Ref.update(calls, (all) => [...all, name]);

      const error = yield* ownedFailure(
        Lifecycle.runOwned({
          baseline: Effect.succeed(empty),
          started: call("started"),
          work: call("deploy").pipe(Effect.andThen(Effect.interrupt)),
          destroy: call("destroy"),
          verify: Effect.as(call("verify"), empty),
          evidence: () => call("evidence"),
          budget: BUDGET,
        }),
      );

      expect(error.failures).toEqual([{ stage: "work", kind: "interrupt", known: null }]);
      const ran = yield* Ref.get(calls);

      expect(ran).toEqual(["started", "deploy", "destroy", "verify", "evidence"]);
    }),
  );
});

describe("Alchemy telemetry gate", () => {
  for (const [label, env, starts] of [
    ["unset", {}, false],
    ["set empty", { DO_NOT_TRACK: "" }, false],
    ["opted out", { ALCHEMY_TELEMETRY_DISABLED: "1" }, true],
    ["do not track", { DO_NOT_TRACK: "1" }, true],
  ] as const) {
    it.effect(`with telemetry ${label}, the owned run ${starts ? "starts" : "neither deploys nor destroys"}`, () =>
      Effect.gen(function* () {
        const cloud = yield* fakeCloud(unrelated);

        const exit = yield* Effect.exit(
          Lifecycle.runOwned({
            ...cloud,
            baseline: Effect.andThen(Lifecycle.alchemyTelemetryOff, cloud.baseline),
            work: Effect.void,
          }),
        ).pipe(Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(env)));

        const calls = yield* Ref.get(cloud.calls);

        expect(Exit.isSuccess(exit)).toBe(starts);
        expect(calls).toEqual(starts ? ["started", "destroy", "evidence"] : []);
        expect(Exit.isFailure(exit) && exit.cause.pipe(Cause.squash, globalThis.String)).toBe(
          starts ? false : "TelemetryExportEnabled",
        );
      }),
    );
  }
});
