import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import * as Providers from "../../src/providers.ts";
import * as PlacementEu from "../domain-placement/eu/worker.ts";
import type { NativeObservation } from "../domain-placement/NativeObservation.ts";
import * as Probe from "../domain-placement/Probe.ts";
import * as Scenario from "../Scenario.ts";
import * as Model from "./domain-jurisdiction/model.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Providers.cloudflareDomainProviders,
  state: Alchemy.localState(),
  dev: true,
});

const Stack = Alchemy.Stack(
  "PouroverE2PlacementSmoke",
  { providers: Providers.cloudflareDomainProviders, state: Alchemy.localState() },
  Effect.gen(function* () {
    const capability = yield* Alchemy.Random("E2Capability");
    const worker = yield* PlacementEu.default;

    yield* worker.bind`E2`({ env: { E2_CAPABILITY: capability.text, E2_PHASE: "local" } });

    return { url: worker.url.as<string>(), capability: capability.text };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll(Scenario.destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

const isMirrorFirst = (o: NativeObservation) => o.className === "Counters.MirrorFirstWorkflow" && o.key === "c-1";

const isFinishedStart = (o: NativeObservation) => isMirrorFirst(o) && o.via === "finished-start";

test(
  "every declared class reports its native id from inside the object",
  Effect.scoped(
    Effect.gen(function* () {
      const { url, capability } = yield* stack;
      const watch = yield* Probe.watching(url, "c-1");

      yield* watch.until(1);
      const receipt = yield* Probe.increment(url, "c-1", 2, "e2-local-1");
      const firstSnapshot = yield* Probe.settledSnapshot(url, "c-1", { view: 2, card: [2], echo: 2, rings: 1 });
      const afterFreshStart = yield* Probe.observationsAt(url, capability);

      expect(firstSnapshot).toEqual({ view: 2, card: [2], echo: 2, rings: 1 });
      expect(Array.filter(afterFreshStart, isFinishedStart)).toEqual([]);

      yield* Probe.increment(url, "c-1", 3, "e2-local-2");

      const snapshot = yield* Probe.settledSnapshot(url, "c-1", { view: 5, card: [2, 3], echo: 2, rings: 2 });
      const observations = yield* Probe.observationsAt(url, capability);

      expect(snapshot).toEqual({ view: 5, card: [2, 3], echo: 2, rings: 2 });
      expect(Probe.classesOf(observations, "local")).toEqual([...Model.hostedClasses].sort());
      expect(Array.every(observations, (observation) => observation.inObject)).toBe(true);
      expect(
        Array.filter(
          observations,
          (observation) => observation.idName !== `${observation.className}/${observation.key}`,
        ),
      ).toEqual([]);
      expect(
        Array.every(observations, (observation) => observation.phase === "local" && observation.jurisdiction === null),
      ).toBe(true);

      const echoed = yield* Probe.touchingEcho(url, "c-9");
      const afterRead = yield* Probe.observationsAt(url, capability);

      expect(echoed).toBe(0);
      expect(
        Function.pipe(
          afterRead,
          Array.filter((observation) => observation.key === "c-9"),
          Array.map((observation) => ({ className: observation.className, inObject: observation.inObject })),
        ),
      ).toEqual([{ className: "Counters.EchoAggregate", inObject: true }]);

      const phase = yield* Probe.getJson(url, "/control/phase", Schema.Struct({ phase: Schema.String }), capability, 0);

      const refused = yield* Effect.flip(
        Probe.getJson(url, "/control/observations", Schema.Array(Schema.String), undefined, 0),
      );

      expect(phase).toEqual({ phase: "local" });
      expect(refused).toEqual(Probe.ControlFailed.make({ route: "/control/observations", status: 403 }));

      const executed = Option.getOrUndefined(
        Array.findFirst(observations, (o) => isMirrorFirst(o) && o.via === undefined),
      );

      yield* Probe.increment(url, "c-1", 1, "e2-local-3");

      const resumed = yield* Probe.settledSnapshot(url, "c-1", { view: 6, card: [2, 3, 1], echo: 2, rings: 3 });
      const started = yield* Probe.observedUntil(url, capability, (all) => Array.some(all, isFinishedStart));
      const afterStart = yield* Probe.snapshotAt(url, "c-1");
      const resent = yield* Probe.increment(url, "c-1", 2, "e2-local-1");

      expect(executed).toEqual({
        phase: "local",
        className: "Counters.MirrorFirstWorkflow",
        key: "c-1",
        inObject: true,
        id: executed?.id,
        idName: "Counters.MirrorFirstWorkflow/c-1",
        jurisdiction: null,
      });
      expect(resumed).toEqual({ view: 6, card: [2, 3, 1], echo: 2, rings: 3 });
      expect(Array.filter(started, isFinishedStart)).toEqual([{ ...executed, via: "finished-start" }]);
      expect(afterStart).toEqual({ view: 6, card: [2, 3, 1], echo: 2, rings: 3 });
      expect(resent).toEqual(receipt);
    }),
  ),
  { timeout: 180_000 },
);
