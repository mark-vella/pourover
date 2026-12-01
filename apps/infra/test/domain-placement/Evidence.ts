import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import type * as Schema from "effect/Schema";

export const makeEvidence = Effect.fnUntraced(function* () {
  const ledger = yield* Ref.make<
    ReadonlyArray<{ readonly at: string; readonly step: string; readonly detail: Schema.Json }>
  >([]);

  const note = (step: string, detail: Schema.Json = null) =>
    Effect.flatMap(DateTime.now, (now) =>
      Ref.update(ledger, Array.append({ at: DateTime.formatIso(now), step, detail })),
    );

  return { ledger, note };
});
