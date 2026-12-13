import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import { cloudflareDomainProviders } from "../../src/providers.ts";
import PlacementEuWorker from "../domain-placement/eu/worker.ts";
import type { NativeObservation } from "../domain-placement/NativeObservation.ts";
import {
  ControlFailed,
  classesOf,
  getJson,
  increment,
  observationsAt,
  observedUntil,
  settledSnapshot,
  snapshotAt,
  touchingEcho,
  watching,
} from "../domain-placement/Probe.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import { hostedClasses } from "./domain-jurisdiction/model.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: cloudflareDomainProviders,
  state: Alchemy.localState(),
  dev: true,
});

const Stack = Alchemy.Stack(
  "PouroverE2PlacementSmoke",
  { providers: cloudflareDomainProviders, state: Alchemy.localState() },
  Effect.gen(function* () {
    const capability = yield* Alchemy.Random("E2Capability");
    const worker = yield* PlacementEuWorker;

    yield* worker.bind`E2`({ env: { E2_CAPABILITY: capability.text, E2_PHASE: "local" } });

    return { url: worker.url.as<string>(), capability: capability.text };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

const isMirrorFirst = (o: NativeObservation) => o.className === "Counters.MirrorFirstWorkflow" && o.key === "c-1";

const isFinishedStart = (o: NativeObservation) => isMirrorFirst(o) && o.via === "finished-start";

test(
  "every declared class reports its native id from inside the object",
  Effect.scoped(
    Effect.gen(function* () {
      const { url, capability } = yield* stack;
      const watch = yield* watching(url, "c-1");

      yield* watch.until(1);
      const receipt = yield* increment(url, "c-1", 2, "e2-local-1");
      const firstSnapshot = yield* settledSnapshot(url, "c-1", { view: 2, card: [2], echo: 2, rings: 1 });
      const afterFreshStart = yield* observationsAt(url, capability);

      expect(firstSnapshot).toEqual({ view: 2, card: [2], echo: 2, rings: 1 });
      expect(Array.filter(afterFreshStart, isFinishedStart)).toEqual([]);

      yield* increment(url, "c-1", 3, "e2-local-2");

      const snapshot = yield* settledSnapshot(url, "c-1", { view: 5, card: [2, 3], echo: 2, rings: 2 });
      const observations = yield* observationsAt(url, capability);

      expect(snapshot).toEqual({ view: 5, card: [2, 3], echo: 2, rings: 2 });
      expect(classesOf(observations, "local")).toEqual([...hostedClasses].sort());
      expect(Array.every(observations, ({ inObject }) => inObject)).toBe(true);
      expect(Array.filter(observations, ({ className, key, idName }) => idName !== `${className}/${key}`)).toEqual([]);
      expect(Array.every(observations, ({ phase, jurisdiction }) => phase === "local" && jurisdiction === null)).toBe(
        true,
      );

      const echoed = yield* touchingEcho(url, "c-9");
      const afterRead = yield* observationsAt(url, capability);

      expect(echoed).toBe(0);
      expect(
        Function.pipe(
          afterRead,
          Array.filter(({ key }) => key === "c-9"),
          Array.map(({ className, inObject }) => ({ className, inObject })),
        ),
      ).toEqual([{ className: "Counters.EchoAggregate", inObject: true }]);

      const phase = yield* getJson(url, "/control/phase", Schema.Struct({ phase: Schema.String }), capability, 0);

      const refused = yield* Effect.flip(
        getJson(url, "/control/observations", Schema.Array(Schema.String), undefined, 0),
      );

      expect(phase).toEqual({ phase: "local" });
      expect(refused).toEqual(ControlFailed.make({ route: "/control/observations", status: 403 }));

      const executed = Option.getOrUndefined(
        Array.findFirst(observations, (o) => isMirrorFirst(o) && o.via === undefined),
      );

      yield* increment(url, "c-1", 1, "e2-local-3");

      const resumed = yield* settledSnapshot(url, "c-1", { view: 6, card: [2, 3, 1], echo: 2, rings: 3 });
      const started = yield* observedUntil(url, capability, (all) => Array.some(all, isFinishedStart));
      const afterStart = yield* snapshotAt(url, "c-1");
      const resent = yield* increment(url, "c-1", 2, "e2-local-1");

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
