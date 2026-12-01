/* oxlint-disable effecttsgo/global-json -- euRecoveryViolations is a synchronous exported check that test/node/domain-placement-recovery.test.ts and the deployed suite call outside Effect; it compares and reports the snapshot and receipt by their exact JSON text */
import * as Array from "effect/Array";
import * as String from "effect/String";

import type { NativeObservation } from "./NativeObservation.ts";
import type { Snapshot } from "./Probe.ts";

export const EU_FINAL: Omit<Snapshot, "total"> = { view: 5, card: [2, 3], echo: 2, rings: 2 };

const when = <A>(condition: boolean, make: () => A): ReadonlyArray<A> => (condition ? [make()] : []);

const pairOf = ({ className, key }: Pick<NativeObservation, "className" | "key">) => `${className}|${key}`;

export const idsOf = (observations: ReadonlyArray<NativeObservation>, phase: string): ReadonlyMap<string, string> =>
  new Map(Array.flatMap(observations, (o) => (o.phase === phase ? [[pairOf(o), o.id ?? "none"] as const] : [])));

export const euRecoveryViolations = (
  expected: { readonly receipt: unknown; readonly ids: ReadonlyMap<string, string> },
  seen: {
    readonly firstFrame: number | null | undefined;
    readonly snapshot: Omit<Snapshot, "total">;
    readonly receipt: unknown;
    readonly observations: ReadonlyArray<NativeObservation>;
  },
): ReadonlyArray<string> => {
  const observed = new Map<string, ReadonlyArray<NativeObservation>>();

  for (const o of seen.observations) {
    const previous = observed.get(pairOf(o)) ?? [];

    observed.set(pairOf(o), [...previous, o]);
  }

  return [
    ...when(seen.firstFrame !== 5, () => `first frame ${globalThis.String(seen.firstFrame)}`),
    ...when(
      JSON.stringify(seen.snapshot) !== JSON.stringify(EU_FINAL),
      () => `snapshot ${JSON.stringify(seen.snapshot)}`,
    ),
    ...when(
      JSON.stringify(seen.receipt) !== JSON.stringify(expected.receipt),
      () => `receipt ${JSON.stringify(seen.receipt)}`,
    ),
    ...Array.flatMap([...expected.ids], ([pair, id]) => {
      const records = observed.get(pair) ?? [];

      return Array.some(records, (o) => o.inObject && o.jurisdiction === "eu" && o.id === id)
        ? []
        : [`${String.replace("|", " ")(pair)} ${records.length === 0 ? "not observed" : "not the same eu object"}`];
    }),
    ...Array.flatMap(seen.observations, (o) =>
      o.inObject && o.jurisdiction === "eu"
        ? []
        : [`${o.className} ${o.key} jurisdiction ${globalThis.String(o.jurisdiction)}`],
    ),
  ];
};
