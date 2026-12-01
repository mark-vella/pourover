import { RuntimeContext } from "alchemy";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";

export const Placed = Schema.TaggedStruct("Placed", {
  className: Schema.String,
  key: Schema.String,
  inObject: Schema.Boolean,
  id: Schema.NullOr(Schema.String),
  idName: Schema.NullOr(Schema.String),
  jurisdiction: Schema.NullOr(Schema.String),
});

export const Alerted = Schema.TaggedStruct("Alerted", {
  userId: Schema.String,
  stage: Schema.String,
  at: Schema.Finite,
});

export const Erased = Schema.TaggedStruct("Erased", {
  userId: Schema.String,
  call: Schema.String,
  result: Schema.Json,
  at: Schema.Finite,
});

export const Stored = Schema.TaggedStruct("Stored", {
  userId: Schema.String,
  command: Schema.String,
  version: Schema.Int,
  events: Schema.Array(Schema.Int),
  receipts: Schema.Array(Schema.Struct({ id: Schema.String, version: Schema.Int })),
  scheduled: Schema.Array(Schema.String),
  at: Schema.Finite,
});

export const Scanned = Schema.TaggedStruct("Scanned", {
  userId: Schema.String,
  seqs: Schema.Array(Schema.Int),
  holdingProfile: Schema.Array(Schema.String),
  at: Schema.Finite,
});

export const DrillEntry = Schema.Union([Placed, Alerted, Erased, Stored, Scanned]);

export type DrillEntry = typeof DrillEntry.Type;

const ENTRY_LIMIT = 2000;

const pad = (n: number) => String.padStart(6, "0")(n.toString());

/** Callers record from inside an aggregate's `blockConcurrencyWhile`, so a hung write must not hold the object. */
const RECORD_DEADLINE = "4 seconds";

/** Deployed Durable Objects run in their own isolates, so the drill records what it observes in one object. */
export class DrillLog extends Cloudflare.DurableObject<DrillLog>()(
  "DrillLog",
  Effect.gen(function* () {
    const state = yield* Cloudflare.DurableObjectState;

    const storage = state.raw.storage;
    const kv = storage.kv;

    // oxlint-disable-next-line effecttsgo/return-effect-in-gen -- Alchemy's two-stage Durable Object form returns the instance Effect.
    return Effect.succeed({
      /** One synchronous transaction, so no other call can take the same index between the read and the write. */
      record: (entry: DrillEntry) =>
        Effect.sync(() =>
          storage.transactionSync(() => {
            const index = kv.get<number>("next") ?? 0;

            kv.put("next", index + 1);
            kv.put(`entry:${pad(index)}`, entry);
          }),
        ),
      list: () =>
        Effect.sync(() =>
          Array.map(
            Array.fromIterable(kv.list<DrillEntry>({ prefix: "entry:", limit: ENTRY_LIMIT })),
            ([, entry]) => entry,
          ),
        ),
    });
  }),
) {}

type Where = Omit<typeof Placed.Type, "_tag" | "className" | "key">;

const placedIn = (native: Option.Option<Cloudflare.DurableObjectState["Service"]>): Where =>
  Option.match(native, {
    onNone: () => ({ inObject: false, id: null, idName: null, jurisdiction: null }),
    onSome: ({ id }) => ({
      inObject: true,
      id: id.toString(),
      idName: id.name ?? null,
      jurisdiction: id.jurisdiction ?? null,
    }),
  });

export class DrillRecorder extends Context.Service<
  DrillRecorder,
  {
    /** Dies when the entry is not stored, so a policy that records an alert is redelivered. */
    readonly record: (entry: DrillEntry) => Effect.Effect<void>;
    /** Records where the running Durable Object is, read from its own id; a lost observation only logs. */
    readonly place: (input: { readonly className: string; readonly key: string }) => Effect.Effect<void>;
  }
>()("@pourover/infra/test/account-case-retention/DrillLog/DrillRecorder", {
  make: Effect.gen(function* () {
    const logs = yield* DrillLog;
    const log = logs.jurisdiction("eu");
    const placed = new Set<string>();

    const record = Effect.fnUntraced(function* (entry: DrillEntry) {
      const runtime = yield* Effect.serviceOption(RuntimeContext).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.die(new Error("A drill entry was recorded outside a runtime context")),
            onSome: Effect.succeed,
          }),
        ),
      );

      yield* log
        .getByName("drill")
        .record(entry)
        .pipe(
          Effect.provideService(RuntimeContext, runtime),
          Effect.timeout(RECORD_DEADLINE),
          // The death reaches a Domain policy's drain, whose own line names no entry.
          Effect.tapError((error) =>
            Effect.logError("Drill entry not recorded", error).pipe(Effect.annotateLogs({ entry: entry._tag })),
          ),
          Effect.orDie,
        );
    });

    const place = Effect.fnUntraced(
      function* ({ className, key }: { readonly className: string; readonly key: string }) {
        const native = yield* Effect.serviceOption(Cloudflare.DurableObjectState);
        const where = placedIn(native);
        const seen = `${className}:${key}:${where.id ?? "none"}`;

        if (placed.has(seen)) {
          return;
        }

        yield* record(Placed.make({ className, key, ...where }));
        placed.add(seen);
      },
      Effect.catchCause((cause) =>
        Effect.logWarning("drill placement not recorded", {
          kind: Cause.hasInterruptsOnly(cause) ? "interrupt" : Cause.hasDies(cause) ? "defect" : "failure",
        }),
      ),
    );

    return { record, place };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
