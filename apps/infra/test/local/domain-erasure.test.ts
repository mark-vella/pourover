import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Domain from "@alchemy.run/domain";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import { destroyUnlessKept } from "../Scenario.ts";
import ErasureDefaultWorker from "./domain-erasure/default/worker.ts";
import ErasureEuWorker from "./domain-erasure/eu/worker.ts";
import { objectsHolding, storesKey } from "./objectsHolding.ts";

const providers = Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
  dev: true,
});

const Stack = Alchemy.Stack(
  "PouroverDomainErasure",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const eu = yield* ErasureEuWorker;
    const unrestricted = yield* ErasureDefaultWorker;

    return {
      eu: eu.url.as<string>(),
      euWorker: eu.workerName.as<string>(),
      unrestricted: unrestricted.url.as<string>(),
    };
  }),
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

const Version = Schema.Struct({ version: Schema.Int });

type Call = typeof Call.Type;

const Call = Schema.Struct({ namespace: Schema.String, name: Schema.String });

const Counts = Schema.Struct({ events: Schema.Int, receipts: Schema.Int, outbox: Schema.Int, scheduled: Schema.Int });

const Erased = Schema.TaggedStruct("Erased", { counts: Counts });

const Behind = Schema.TaggedStruct("Behind", { version: Schema.Int });

const Erasure = Schema.Struct({ result: Schema.Union([Erased, Behind]), calls: Schema.Array(Call) });

const Died = Schema.Struct({ died: Schema.String });

const Last = Schema.TaggedUnion({ Stored: { seq: Schema.Int, event: Schema.String }, None: {} });

const storedAt = (seq: number, event: string) => Last.cases.Stored.make({ seq, event });

const noEvent = Last.cases.None.make({});

const Purged = Schema.Struct({ result: Schema.Struct({ purged: Schema.Int }), calls: Schema.Array(Call) });

const Stored = Schema.Struct({
  version: Schema.Int,
  events: Schema.Array(Schema.Int),
  receipts: Schema.Array(Schema.String),
  scheduled: Schema.Array(Schema.String),
});

const Lease = Schema.Struct({
  planted: Schema.Finite.pipe(Schema.NullOr),
  starts: Schema.Array(Schema.Finite),
});

type Run = typeof Run.Type;

const Run = Schema.Struct({ seq: Schema.Int, inbox: Schema.Array(Schema.Int), seen: Schema.Array(Schema.String) });

const Runs = Schema.Array(Run);

const getJson = <S extends Schema.Top>(url: string, schema: S) =>
  HttpClient.get(url).pipe(
    Effect.filterOrFail((response) => response.status === 200),
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 40 }),
  );

/** Waits until the runs satisfy `found`, or answers the runs as they stand after 30 seconds, for the assertion. */
const untilRun = (url: string, found: (runs: ReadonlyArray<Run>) => boolean) =>
  getJson(url, Runs).pipe(
    Effect.repeat({ schedule: Schedule.spaced("100 millis"), until: found }),
    Effect.timeoutOrElse({ duration: "30 seconds", orElse: () => getJson(url, Runs) }),
  );

const Hold = Schema.Struct({
  state: Schema.Literals(["none", "armed", "waiting", "list", "fail", "stored-fail"]),
});

const Released = Schema.Struct({ released: Schema.Boolean });

const untilListingHeld = (url: string) =>
  getJson(url, Hold).pipe(
    Effect.repeat({ schedule: Schedule.spaced("100 millis"), until: (hold) => hold.state === "waiting" }),
    Effect.timeout("30 seconds"),
  );

/** Commits an instance's first command, `Close`, and erases it with `unlist` while that commit's listing is held. */
const eraseDuringListing = Effect.fnUntraced(function* (input: {
  readonly url: string;
  readonly id: string;
  readonly outcome: "list" | "fail" | "stored-fail";
}) {
  yield* getJson(`${input.url}/hold/${input.id}`, Hold);
  const closing = yield* Effect.forkChild(getJson(`${input.url}/close/${input.id}`, Version));
  yield* untilListingHeld(`${input.url}/holding/${input.id}`);

  const erased = yield* getJson(`${input.url}/erase/${input.id}/1?unlist`, Erasure);
  const released = yield* getJson(`${input.url}/release/${input.id}/${input.outcome}`, Released);
  const closed = yield* Fiber.join(closing);

  return { erased: erased.result, released, closed };
});

const Named = Schema.Array(Schema.Struct({ route: Schema.String, file: Schema.String }));

type WorkerTarget = { readonly url: string; readonly worker: string; readonly id: string };

/** Lists the routes of the Worker's objects whose stored rows hold `text`, among those the fixture names for `id`. */
const heldBy = Effect.fnUntraced(function* (input: WorkerTarget & { readonly text?: string | undefined }) {
  const named = yield* getJson(`${input.url}/objects/${input.id}`, Named);

  return yield* objectsHolding({ worker: input.worker, text: input.text ?? input.id, named });
});

const Unlists = Schema.Struct({ unlists: Schema.Int });

/**
 * Waits until directory nodes were asked `count` times to take back an object's listing row.
 *
 * Queries `source` through `query` (`?policy` names the source's stream), or returns the count after 30 seconds for
 * the assertion. Since beta.88 a listing runs in a job after its commit's reply.
 */
const untilTakenBack = (input: {
  readonly url: string;
  readonly id: string;
  readonly source: string;
  readonly count: number;
  readonly query?: string | undefined;
}) => {
  const query = input.query ?? "";

  const asked = getJson(
    `${input.url}/unlists/${input.id}?source=${input.source}${query === "" ? "" : `&${query}`}`,
    Unlists,
  );

  return asked.pipe(
    Effect.repeat({ schedule: Schedule.spaced("100 millis"), until: (answer) => answer.unlists >= input.count }),
    Effect.timeoutOrElse({ duration: "30 seconds", orElse: () => asked }),
  );
};

/** Holds until the directory has listed the instance and each object its delivery reached. */
const untilListed = (input: WorkerTarget & { readonly holders: ReadonlyArray<string> }) =>
  heldBy(input).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("100 millis"),
      until: (held) => Array.every(input.holders, (holder) => Array.contains(held, holder)),
    }),
    Effect.timeout("30 seconds"),
  );

/** Waits until exactly `holders` hold `id`, or answers the holders as they stand after 30 seconds, for the assertion. */
const untilHeld = (input: WorkerTarget & { readonly holders: ReadonlyArray<string> }) =>
  heldBy(input).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("200 millis"),
      until: (held) => Array.makeEquivalence(String.Equivalence)(held, input.holders),
    }),
    Effect.timeoutOrElse({ duration: "30 seconds", orElse: () => heldBy(input) }),
  );

const callsFor = (id: string, calls: ReadonlyArray<Call>) =>
  Array.filter(calls, (call) => call.name === id || call.name === `Ledger/${id}`);

const directoryCalls = (calls: ReadonlyArray<Call>) =>
  Function.pipe(
    calls,
    Array.map((call) => call.namespace),
    Array.filter((namespace) => Function.pipe(namespace, String.startsWith("Erasures.DomainDirectory"))),
  );

test(
  "erases events and receipts through the version, keeps the version, and cancels only the named jobs while open",
  Effect.gen(function* () {
    const { eu } = yield* stack;
    yield* getJson(`${eu}/fill/h-1/3`, Version);
    yield* getJson(`${eu}/schedule/h-1/case-review:h-1`, Schema.Unknown);
    yield* getJson(`${eu}/schedule/h-1/case-expire:h-1`, Schema.Unknown);
    yield* getJson(`${eu}/schedule/h-1/remind:h-1`, Schema.Unknown);

    const first = yield* getJson(`${eu}/erase/h-1/3?cancel=case-review:h-1&cancel=case-expire:h-1`, Erasure);
    const second = yield* getJson(`${eu}/erase/h-1/3?cancel=case-review:h-1&cancel=case-expire:h-1`, Erasure);
    const resent = yield* getJson(`${eu}/fill/h-1/1`, Version);
    const found = yield* getJson(`${eu}/stored/h-1`, Stored);
    const resentAgain = yield* getJson(`${eu}/fill/h-1/1`, Version);
    const next = yield* getJson(`${eu}/note/h-1/plain`, Version);

    expect({
      first: first.result,
      addressed: callsFor("h-1", first.calls),
      second: second.result,
      resent,
      found,
      resentAgain,
      next,
    }).toStrictEqual({
      first: Erased.make({ counts: { events: 3, receipts: 3, outbox: 0, scheduled: 2 } }),
      addressed: [{ namespace: "Erasures.LedgerAggregate@eu", name: "h-1" }],
      second: Erased.make({ counts: { events: 0, receipts: 0, outbox: 0, scheduled: 0 } }),
      resent: { version: 4 },
      found: { version: 3, events: [], receipts: [], scheduled: ["remind:h-1"] },
      resentAgain: { version: 4 },
      next: { version: 5 },
    });
  }),
  { timeout: 120_000 },
);

test(
  "a repeated erase cancels only the erased case's own job ids, not a newer case's",
  Effect.gen(function* () {
    const { eu } = yield* stack;
    yield* getJson(`${eu}/fill/r-1/1`, Version);
    yield* getJson(`${eu}/schedule/r-1/case-review:1`, Schema.Unknown);

    const first = yield* getJson(`${eu}/erase/r-1/1?cancel=case-review:1`, Erasure);
    yield* getJson(`${eu}/note/r-1/plain?commandId=note:2`, Version);
    yield* getJson(`${eu}/schedule/r-1/case-review:12`, Schema.Unknown);
    yield* getJson(`${eu}/schedule/r-1/case-expire:2`, Schema.Unknown);
    const repeated = yield* getJson(`${eu}/erase/r-1/1?cancel=case-review:1`, Erasure);
    const next = yield* getJson(`${eu}/note/r-1/plain`, Version);
    const found = yield* getJson(`${eu}/stored/r-1`, Stored);

    expect({ first: first.result, repeated: repeated.result, next, found }).toStrictEqual({
      first: Erased.make({ counts: { events: 1, receipts: 1, outbox: 0, scheduled: 1 } }),
      repeated: Erased.make({ counts: { events: 0, receipts: 0, outbox: 0, scheduled: 0 } }),
      next: { version: 3 },
      found: { version: 2, events: [2], receipts: ["note:2"], scheduled: ["case-expire:2", "case-review:12"] },
    });
  }),
  { timeout: 120_000 },
);

test(
  "cancels every scheduled job when the stored state is the erasable one",
  Effect.gen(function* () {
    const { eu } = yield* stack;
    yield* getJson(`${eu}/fill/h-2/1`, Version);
    yield* getJson(`${eu}/close/h-2`, Version);
    yield* getJson(`${eu}/schedule/h-2/remind:h-2`, Schema.Unknown);
    yield* getJson(`${eu}/schedule/h-2/case-expire:h-2`, Schema.Unknown);

    const erased = yield* getJson(`${eu}/erase/h-2/2`, Erasure);
    const next = yield* getJson(`${eu}/note/h-2/plain`, Version);
    const found = yield* getJson(`${eu}/stored/h-2`, Stored);

    expect({ erased: erased.result, next, found }).toStrictEqual({
      erased: Erased.make({ counts: { events: 2, receipts: 2, outbox: 0, scheduled: 2 } }),
      next: { version: 3 },
      found: { version: 2, events: [], receipts: [], scheduled: [] },
    });
  }),
  { timeout: 120_000 },
);

test(
  "a rejected command stores nothing, so upstream lists only an instance that committed",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    const refused = yield* getJson(`${eu}/refuse/rejected-1?commandId=refused-by-rejected-1`, Schema.Unknown);
    // Upstream notes the listing in the commit's own transaction (`listAfterCommit`), so a listed rejection would
    // already hold the id in the instance's `bf:id` here.
    const held = yield* heldBy({ url: eu, worker: euWorker, id: "rejected-1" });
    const receiptHeld = yield* heldBy({ url: eu, worker: euWorker, id: "rejected-1", text: "refused-by-rejected-1" });

    yield* getJson(`${eu}/fill/rejected-1/1`, Version);

    const committedHeld = yield* untilListed({
      url: eu,
      worker: euWorker,
      id: "rejected-1",
      holders: ["Erasures.DomainDirectory[Ledger]"],
    });

    expect({ refused, held, receiptHeld, committedHeld }).toStrictEqual({
      refused: { refused: "Refused" },
      held: [],
      receiptHeld: [],
      committedHeld: ["Erasures.DomainDirectory[Ledger]", "Erasures.LedgerAggregate"],
    });
  }),
  { timeout: 120_000 },
);

test(
  "takes an instance out of the backfill directory only in the named state, and a later send does not list it again",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    yield* getJson(`${eu}/fill/listed-open/1`, Version);
    const open = yield* getJson(`${eu}/erase/listed-open/1?unlist`, Erasure);

    const openHeld = yield* untilListed({
      url: eu,
      worker: euWorker,
      id: "listed-open",
      holders: ["Erasures.DomainDirectory[Ledger]"],
    });

    yield* getJson(`${eu}/fill/listed-closed/1`, Version);
    yield* getJson(`${eu}/close/listed-closed`, Version);
    const closed = yield* getJson(`${eu}/erase/listed-closed/2?unlist`, Erasure);
    const closedHeld = yield* heldBy({ url: eu, worker: euWorker, id: "listed-closed" });
    const repeated = yield* getJson(`${eu}/erase/listed-closed/2?unlist`, Erasure);
    const later = yield* getJson(`${eu}/fill/listed-closed/1`, Version);
    const laterHeld = yield* heldBy({ url: eu, worker: euWorker, id: "listed-closed" });

    expect({
      open: open.result,
      openUnlistedAt: directoryCalls(open.calls),
      openHeld,
      closed: closed.result,
      closedUnlistedAt: directoryCalls(closed.calls),
      closedHeld,
      repeated: repeated.result,
      repeatedUnlistedAt: directoryCalls(repeated.calls),
      later,
      laterHeld,
    }).toStrictEqual({
      open: Erased.make({ counts: { events: 1, receipts: 1, outbox: 0, scheduled: 0 } }),
      openUnlistedAt: [],
      openHeld: ["Erasures.DomainDirectory[Ledger]", "Erasures.LedgerAggregate"],
      closed: Erased.make({ counts: { events: 2, receipts: 2, outbox: 0, scheduled: 0 } }),
      // The instance's own row, then each unkeyed policy's that reads Ledger (Probe, Sink, ArraySourced).
      closedUnlistedAt: Array.replicate("Erasures.DomainDirectory@eu", 4),
      closedHeld: [],
      repeated: Erased.make({ counts: { events: 0, receipts: 0, outbox: 0, scheduled: 0 } }),
      repeatedUnlistedAt: Array.replicate("Erasures.DomainDirectory@eu", 4),
      later: { version: 3 },
      laterHeld: ["Erasures.LedgerAggregate"],
    });
  }),
  { timeout: 120_000 },
);

test(
  "an erase that unlists an instance wins over that instance's listing still in flight",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    const raced = yield* eraseDuringListing({ url: eu, id: "overlapped-listing", outcome: "list" });
    // The erase's own walk asks once; the listing it overlapped takes its row back with a second.
    const takenBack = yield* untilTakenBack({ url: eu, id: "overlapped-listing", source: "Ledger", count: 2 });
    const listedHeld = yield* heldBy({ url: eu, worker: euWorker, id: "overlapped-listing" });
    const later = yield* getJson(`${eu}/fill/overlapped-listing/1`, Version);
    const laterHeld = yield* heldBy({ url: eu, worker: euWorker, id: "overlapped-listing" });

    expect({ ...raced, takenBack, listedHeld, later, laterHeld }).toStrictEqual({
      erased: Erased.make({ counts: { events: 1, receipts: 1, outbox: 0, scheduled: 0 } }),
      released: { released: true },
      closed: { version: 1 },
      takenBack: { unlists: 2 },
      listedHeld: [],
      later: { version: 2 },
      laterHeld: ["Erasures.LedgerAggregate"],
    });
  }),
  { timeout: 120_000 },
);

test(
  "a later accepted command does not list an unlisted instance whose own listing failed",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    const raced = yield* eraseDuringListing({ url: eu, id: "failed-listing", outcome: "fail" });
    const failedHeld = yield* heldBy({ url: eu, worker: euWorker, id: "failed-listing" });
    const later = yield* getJson(`${eu}/fill/failed-listing/1`, Version);
    const laterHeld = yield* heldBy({ url: eu, worker: euWorker, id: "failed-listing" });

    expect({ ...raced, failedHeld, later, laterHeld }).toStrictEqual({
      erased: Erased.make({ counts: { events: 1, receipts: 1, outbox: 0, scheduled: 0 } }),
      released: { released: true },
      closed: { version: 1 },
      failedHeld: [],
      later: { version: 2 },
      laterHeld: ["Erasures.LedgerAggregate"],
    });
  }),
  { timeout: 120_000 },
);

test(
  "an unlisting erase also takes back the directory row each unkeyed policy that read the instance listed itself under",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    yield* getJson(`${eu}/note/policy-listed/plain`, Version);
    yield* untilRun(
      `${eu}/runs/policy-listed`,
      Array.some((run) => run.seq === 1),
    );
    yield* getJson(`${eu}/close/policy-listed`, Version);

    const before = yield* untilListed({
      url: eu,
      worker: euWorker,
      id: "policy-listed",
      holders: ["Erasures.DomainDirectory[Ledger]", "Erasures.DomainDirectory[ProbePolicy]"],
    });

    const erased = yield* getJson(`${eu}/erase/policy-listed/2?unlist`, Erasure);
    const after = yield* heldBy({ url: eu, worker: euWorker, id: "policy-listed" });

    expect({ before, erased: erased.result, after }).toStrictEqual({
      before: [
        "Erasures.DomainDirectory[Ledger]",
        "Erasures.DomainDirectory[ProbePolicy]",
        "Erasures.LedgerAggregate",
        "Erasures.ProbePolicy",
      ],
      erased: Erased.make({ counts: { events: 2, receipts: 2, outbox: 0, scheduled: 0 } }),
      // The policy keeps its seen markers, which name the instance's stream.
      after: ["Erasures.ProbePolicy"],
    });
  }),
  { timeout: 120_000 },
);

test(
  "a policy delivery still listing when an unlisting erase commits takes its row back, and a later delivery lists nothing",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    yield* getJson(`${eu}/hold/late-policy?policy`, Hold);
    yield* getJson(`${eu}/note/late-policy/plain`, Version);
    yield* untilListingHeld(`${eu}/holding/late-policy?policy`);
    yield* getJson(`${eu}/close/late-policy`, Version);

    const erased = yield* getJson(`${eu}/erase/late-policy/2?unlist`, Erasure);
    const released = yield* getJson(`${eu}/release/late-policy/list?policy`, Released);

    // The erase's own walk asks once; the listing it overlapped takes its row back with a second.
    const takenBack = yield* untilTakenBack({
      url: eu,
      id: "late-policy",
      source: "ProbePolicy",
      count: 2,
      query: "policy",
    });

    const listedHeld = yield* heldBy({ url: eu, worker: euWorker, id: "late-policy" });

    yield* getJson(`${eu}/note/late-policy/plain`, Version);
    yield* untilRun(
      `${eu}/runs/late-policy`,
      Array.some((run) => run.seq === 3),
    );
    const laterHeld = yield* heldBy({ url: eu, worker: euWorker, id: "late-policy" });

    expect({ erased: erased.result, released, takenBack, listedHeld, laterHeld }).toStrictEqual({
      // The held delivery's outbox row is still undelivered.
      erased: Erased.make({ counts: { events: 2, receipts: 2, outbox: 1, scheduled: 0 } }),
      released: { released: true },
      takenBack: { unlists: 2 },
      listedHeld: ["Erasures.ProbePolicy"],
      laterHeld: ["Erasures.LedgerAggregate", "Erasures.ProbePolicy"],
    });
  }),
  { timeout: 120_000 },
);

test(
  "a listing whose directory stored the row and then failed takes the row back once an erase unlisted the instance",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    const raced = yield* eraseDuringListing({ url: eu, id: "stored-then-failed", outcome: "stored-fail" });
    // The erase's own walk, then the take-back the failed listing scheduled.
    const takenBack = yield* untilTakenBack({ url: eu, id: "stored-then-failed", source: "Ledger", count: 2 });
    const held = yield* untilHeld({ url: eu, worker: euWorker, id: "stored-then-failed", holders: [] });

    expect({ ...raced, takenBack, held }).toStrictEqual({
      erased: Erased.make({ counts: { events: 1, receipts: 1, outbox: 0, scheduled: 0 } }),
      released: { released: true },
      closed: { version: 1 },
      takenBack: { unlists: 2 },
      held: [],
    });
  }),
  { timeout: 120_000 },
);

test(
  "a take-back of an overlapped listing's row that fails is retried until the row is gone, and no backfill id is kept",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    yield* getJson(`${eu}/hold/retaken-listing`, Hold);
    const closing = yield* Effect.forkChild(getJson(`${eu}/close/retaken-listing`, Version));
    yield* untilListingHeld(`${eu}/holding/retaken-listing`);
    const erased = yield* getJson(`${eu}/erase/retaken-listing/1?unlist`, Erasure);
    // The erase's own walk has run; the take-back's first walk fails.
    yield* getJson(`${eu}/fail-unlist/retaken-listing?source=Ledger`, Hold);
    const released = yield* getJson(`${eu}/release/retaken-listing/list`, Released);
    const closed = yield* Fiber.join(closing);

    // The erase's walk, the failed take-back, then its retry.
    const takenBack = yield* untilTakenBack({ url: eu, id: "retaken-listing", source: "Ledger", count: 3 });
    const held = yield* untilHeld({ url: eu, worker: euWorker, id: "retaken-listing", holders: [] });

    expect({ erased: erased.result, released, closed, takenBack, held }).toStrictEqual({
      erased: Erased.make({ counts: { events: 1, receipts: 1, outbox: 0, scheduled: 0 } }),
      released: { released: true },
      closed: { version: 1 },
      takenBack: { unlists: 3 },
      held: [],
    });
  }),
  { timeout: 120_000 },
);

test(
  "a policy's take-back of its row that fails is retried until the row is gone, and no backfill id is kept",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    yield* getJson(`${eu}/hold/retaken-policy?policy`, Hold);
    yield* getJson(`${eu}/note/retaken-policy/plain`, Version);
    yield* untilListingHeld(`${eu}/holding/retaken-policy?policy`);
    yield* getJson(`${eu}/close/retaken-policy`, Version);

    const erased = yield* getJson(`${eu}/erase/retaken-policy/2?unlist`, Erasure);
    // The erase's own walk of the policy's row has run; the take-back's first walk fails.
    yield* getJson(`${eu}/fail-unlist/retaken-policy?policy&source=ProbePolicy`, Hold);
    const released = yield* getJson(`${eu}/release/retaken-policy/list?policy`, Released);

    // The erase's walk, the failed take-back, then its retry.
    const takenBack = yield* untilTakenBack({
      url: eu,
      id: "retaken-policy",
      source: "ProbePolicy",
      count: 3,
      query: "policy",
    });

    // The policy keeps its seen markers, which name the instance's stream.
    const held = yield* untilHeld({
      url: eu,
      worker: euWorker,
      id: "retaken-policy",
      holders: ["Erasures.ProbePolicy"],
    });

    expect({ erased: erased.result, released, takenBack, held }).toStrictEqual({
      erased: Erased.make({ counts: { events: 2, receipts: 2, outbox: 1, scheduled: 0 } }),
      released: { released: true },
      takenBack: { unlists: 3 },
      held: ["Erasures.ProbePolicy"],
    });
  }),
  { timeout: 120_000 },
);

test(
  "an unlisting erase whose own walk fails dies, and its repeat walks the row out",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    yield* getJson(`${eu}/close/walk-fails`, Version);

    yield* untilListed({
      url: eu,
      worker: euWorker,
      id: "walk-fails",
      holders: ["Erasures.DomainDirectory[Ledger]"],
    });

    yield* getJson(`${eu}/fail-unlist/walk-fails?source=Ledger`, Hold);

    const first = yield* getJson(`${eu}/erase/walk-fails/1?unlist`, Schema.Union([Erasure, Died]));
    const firstHeld = yield* heldBy({ url: eu, worker: euWorker, id: "walk-fails" });
    const repeated = yield* getJson(`${eu}/erase/walk-fails/1?unlist`, Erasure);
    const repeatedHeld = yield* heldBy({ url: eu, worker: euWorker, id: "walk-fails" });

    expect({ died: "died" in first, firstHeld, repeated: repeated.result, repeatedHeld }).toStrictEqual({
      died: true,
      // The erase committed: only the directory row, which its failed walk left, still holds the id.
      firstHeld: ["Erasures.DomainDirectory[Ledger]"],
      repeated: Erased.make({ counts: { events: 0, receipts: 0, outbox: 0, scheduled: 0 } }),
      repeatedHeld: [],
    });
  }),
  { timeout: 120_000 },
);

test(
  "an unlisting erase run from inside a policy's own delivery takes that policy's row and the instance's out",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    yield* getJson(`${eu}/remove/self-erased`, Version);

    const answered = yield* getJson(`${eu}/erased-by/self-erased`, Schema.Array(Schema.String)).pipe(
      Effect.repeat({ schedule: Schedule.spaced("100 millis"), until: Array.isReadonlyArrayNonEmpty }),
      Effect.timeout("30 seconds"),
    );

    // The erase's walk of the policy's own row, which it ran after marking that same policy object unlisted.
    const policyWalked = yield* getJson(`${eu}/unlists/self-erased?source=EraserPolicy&policy=Account`, Unlists);

    // The policy keeps its seen marker, which names the instance's stream.
    const held = yield* untilHeld({
      url: eu,
      worker: euWorker,
      id: "self-erased",
      holders: ["Erasures.EraserPolicy"],
    });

    expect({ answered, policyWalked, held }).toStrictEqual({
      answered: ["Erased"],
      policyWalked: { unlists: 1 },
      held: ["Erasures.EraserPolicy"],
    });
  }),
  { timeout: 120_000 },
);

test(
  "an erase deletes the retention index row of each receipt it erases",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    yield* getJson(`${eu}/close/aged-1?commandId=aged-receipt-of-aged-1`, Version);
    const before = yield* heldBy({ url: eu, worker: euWorker, id: "aged-1", text: "aged-receipt-of-aged-1" });
    const erased = yield* getJson(`${eu}/erase/aged-1/1`, Erasure);
    const after = yield* heldBy({ url: eu, worker: euWorker, id: "aged-1", text: "aged-receipt-of-aged-1" });

    expect({ before, erased: erased.result, after }).toStrictEqual({
      before: ["Erasures.LedgerAggregate"],
      erased: Erased.make({ counts: { events: 1, receipts: 1, outbox: 0, scheduled: 0 } }),
      after: [],
    });
  }),
  { timeout: 120_000 },
);

test(
  "erases undelivered outbox rows at or below through and keeps the later ones",
  Effect.gen(function* () {
    const { eu } = yield* stack;
    yield* getJson(`${eu}/park/h-3`, Version);
    yield* getJson(`${eu}/park/h-3`, Version);
    yield* getJson(`${eu}/park/h-3`, Version);

    const lower = yield* getJson(`${eu}/erase/h-3/2`, Erasure);
    const rest = yield* getJson(`${eu}/erase/h-3/3`, Erasure);

    expect({ lower: lower.result, rest: rest.result }).toStrictEqual({
      lower: Erased.make({ counts: { events: 2, receipts: 2, outbox: 2, scheduled: 0 } }),
      rest: Erased.make({ counts: { events: 1, receipts: 1, outbox: 1, scheduled: 0 } }),
    });
  }),
  { timeout: 120_000 },
);

test(
  "purges a policy's inbox for one source through the seq and keeps its seen markers",
  Effect.gen(function* () {
    const { eu } = yield* stack;
    yield* getJson(`${eu}/note/i-1/stuck`, Version);
    yield* getJson(`${eu}/note/i-1/stuck`, Version);
    yield* getJson(`${eu}/note/i-1/stuck`, Version);
    yield* untilRun(
      `${eu}/runs/i-1`,
      Array.some((run) => run.seen.length === 3),
    );

    const first = yield* getJson(`${eu}/purge/i-1/3`, Purged);
    const second = yield* getJson(`${eu}/purge/i-1/3`, Purged);
    const next = yield* getJson(`${eu}/note/i-1/plain`, Version);

    const runs = yield* untilRun(
      `${eu}/runs/i-1`,
      Array.some((run) => run.seq === 4),
    );

    expect({
      first: first.result,
      addressed: callsFor("i-1", first.calls),
      second: second.result,
      next,
      ran: Array.filter(runs, (run) => run.seq === 4),
    }).toStrictEqual({
      first: { purged: 3 },
      addressed: [{ namespace: "Erasures.ProbePolicy@eu", name: "Ledger/i-1" }],
      second: { purged: 0 },
      next: { version: 4 },
      ran: [
        {
          seq: 4,
          inbox: [4],
          seen: ["seen:Ledger/i-1:1", "seen:Ledger/i-1:2", "seen:Ledger/i-1:3", "seen:Ledger/i-1:4"],
        },
      ],
    });
  }),
  { timeout: 120_000 },
);

test(
  "a drain whose lease another drain took neither acknowledges its row nor releases that drain's lease",
  Effect.gen(function* () {
    const { eu } = yield* stack;
    yield* getJson(`${eu}/note/lease-1/steal`, Version);
    yield* untilRun(
      `${eu}/runs/lease-1`,
      Array.some((run) => run.seq === 1),
    );
    yield* getJson(`${eu}/note/lease-1/plain`, Version);

    const runs = yield* untilRun(
      `${eu}/runs/lease-1`,
      Array.some((run) => run.seq === 2),
    );

    const lease = yield* getJson(`${eu}/lease/lease-1`, Lease);
    const maybeRerunAt = Array.get(lease.starts, 1);

    expect({
      runs,
      starts: lease.starts.length,
      // The stale drain left the planted lease in place, so the next drain waited until it expired.
      rerunAfterPlantedExpiry: Option.exists(
        Option.all([Option.fromNullishOr(lease.planted), maybeRerunAt]),
        ([planted, at]) => at >= planted,
      ),
    }).toStrictEqual({
      runs: [
        { seq: 1, inbox: [1], seen: ["seen:Ledger/lease-1:1"] },
        // The row stayed when its drain lost the lease, so the next drain, once the taken lease expired, runs it again.
        { seq: 1, inbox: [1, 2], seen: ["seen:Ledger/lease-1:1", "seen:Ledger/lease-1:2"] },
        { seq: 2, inbox: [2], seen: ["seen:Ledger/lease-1:1", "seen:Ledger/lease-1:2"] },
      ],
      starts: 3,
      rerunAfterPlantedExpiry: true,
    });
  }),
  { timeout: 120_000 },
);

test(
  "a drain whose lease was deleted rather than taken runs its row again with nothing more staged",
  Effect.gen(function* () {
    const { eu } = yield* stack;
    yield* getJson(`${eu}/note/dropped-1/drop`, Version);

    const runs = yield* untilRun(`${eu}/runs/dropped-1`, (found) => found.length >= 2);

    expect(runs).toStrictEqual([
      { seq: 1, inbox: [1], seen: ["seen:Ledger/dropped-1:1"] },
      // Its drain stopped before acknowledging the row, and started another run, which runs the row again.
      { seq: 1, inbox: [1], seen: ["seen:Ledger/dropped-1:1"] },
    ]);
  }),
  { timeout: 120_000 },
);

test(
  "answers Behind and changes nothing when the version is below through",
  Effect.gen(function* () {
    const { eu } = yield* stack;
    yield* getJson(`${eu}/schedule/b-1/case-expire:b-1`, Schema.Unknown);
    const empty = yield* getJson(`${eu}/erase/b-1/1?cancel=case-expire:b-1`, Erasure);
    const emptyNext = yield* getJson(`${eu}/note/b-1/plain`, Version);
    const emptyFound = yield* getJson(`${eu}/stored/b-1`, Stored);

    yield* getJson(`${eu}/fill/b-2/2`, Version);
    const short = yield* getJson(`${eu}/erase/b-2/3`, Erasure);
    const shortNext = yield* getJson(`${eu}/note/b-2/plain`, Version);
    const shortFound = yield* getJson(`${eu}/stored/b-2`, Stored);

    expect({
      empty: empty.result,
      emptyNext,
      emptyFound,
      short: short.result,
      shortNext,
      shortFound,
    }).toStrictEqual({
      empty: Behind.make({ version: 0 }),
      emptyNext: { version: 1 },
      emptyFound: { version: 0, events: [], receipts: [], scheduled: ["case-expire:b-1"] },
      short: Behind.make({ version: 2 }),
      shortNext: { version: 3 },
      shortFound: { version: 2, events: [1, 2], receipts: ["fill:1", "fill:2"], scheduled: [] },
    });
  }),
  { timeout: 120_000 },
);

test(
  "refuses through 0 as an invalid seq and cancels nothing",
  Effect.gen(function* () {
    const { eu } = yield* stack;
    yield* getJson(`${eu}/schedule/z-1/case-expire:z-1`, Schema.Unknown);
    const refused = yield* getJson(`${eu}/erase/z-1/0?cancel=case-expire:z-1`, Died);
    const next = yield* getJson(`${eu}/note/z-1/plain`, Version);
    const found = yield* getJson(`${eu}/stored/z-1`, Stored);

    expect({ refused, next, found }).toStrictEqual({
      refused: { died: "Error: Erasure needs a positive integer seq, got 0" },
      next: { version: 1 },
      found: { version: 0, events: [], receipts: [], scheduled: ["case-expire:z-1"] },
    });
  }),
  { timeout: 120_000 },
);

test(
  "erases 300 events and their receipts in one call, past the 128-key delete limit",
  Effect.gen(function* () {
    const { eu } = yield* stack;
    const filled = yield* getJson(`${eu}/fill/l-1/320`, Version);
    const erased = yield* getJson(`${eu}/erase/l-1/300`, Erasure);
    const next = yield* getJson(`${eu}/note/l-1/plain`, Version);
    const found = yield* getJson(`${eu}/stored/l-1`, Stored);

    expect({
      filled,
      erased: erased.result,
      next,
      firstKept: found.events[0],
      kept: found.events.length,
      receipts: found.receipts.length,
    }).toStrictEqual({
      filled: { version: 320 },
      erased: Erased.make({ counts: { events: 300, receipts: 300, outbox: 0, scheduled: 0 } }),
      next: { version: 321 },
      firstKept: 301,
      kept: 20,
      receipts: 20,
    });
  }),
  { timeout: 180_000 },
);

test(
  "without a jurisdiction, erasure addresses the unrestricted namespaces the platform routes with",
  Effect.gen(function* () {
    const { unrestricted } = yield* stack;
    yield* getJson(`${unrestricted}/note/a-1/stuck`, Version);
    yield* untilRun(
      `${unrestricted}/runs/a-1`,
      Array.some((run) => run.seen.length === 1),
    );

    const erased = yield* getJson(`${unrestricted}/erase/a-1/1`, Erasure);
    const purged = yield* getJson(`${unrestricted}/purge/a-1/1`, Purged);

    expect({
      erased: erased.result._tag,
      erasedAt: callsFor("a-1", erased.calls),
      purged: purged.result,
      purgedAt: callsFor("a-1", purged.calls),
    }).toStrictEqual({
      erased: "Erased",
      erasedAt: [{ namespace: "Erasures.LedgerAggregate", name: "a-1" }],
      purged: { purged: 1 },
      purgedAt: [{ namespace: "Erasures.ProbePolicy", name: "Ledger/a-1" }],
    });
  }),
  { timeout: 120_000 },
);

const Seen = Schema.Struct({ result: Schema.Int, calls: Schema.Array(Call) });

const Advanced = Schema.Struct({
  result: Schema.Struct({ before: Schema.Int, after: Schema.Int }),
  calls: Schema.Array(Call),
});

test(
  "advances the version past a gap, keeping state, events, receipts and jobs, and a resend, the next event and its policy work across it",
  Effect.gen(function* () {
    const { eu } = yield* stack;
    yield* getJson(`${eu}/note/v-1/plain?commandId=note:1`, Version);
    yield* getJson(`${eu}/note/v-1/plain?commandId=note:2`, Version);
    yield* getJson(`${eu}/schedule/v-1/remind:v-1`, Schema.Unknown);
    yield* untilRun(
      `${eu}/runs/v-1`,
      Array.some((run) => run.seen.length === 2),
    );

    const seenBefore = yield* getJson(`${eu}/seen/v-1`, Seen);
    const first = yield* getJson(`${eu}/advance/v-1/10`, Advanced);
    const repeated = yield* getJson(`${eu}/advance/v-1/10`, Advanced);
    const lower = yield* getJson(`${eu}/advance/v-1/5`, Advanced);
    const resent = yield* getJson(`${eu}/note/v-1/plain?commandId=note:1`, Version);
    const next = yield* getJson(`${eu}/note/v-1/plain?commandId=note:3`, Version);
    const found = yield* getJson(`${eu}/stored/v-1`, Stored);

    const runs = yield* untilRun(
      `${eu}/runs/v-1`,
      Array.some((run) => run.seq === 11),
    );

    const seenAfter = yield* getJson(`${eu}/seen/v-1`, Seen);

    expect({
      seenBefore: seenBefore.result,
      seenAt: Function.pipe(
        callsFor("v-1", seenBefore.calls),
        Array.map((call) => call.namespace),
        Array.sort(Order.String),
      ),
      first: first.result,
      advancedAt: callsFor("v-1", first.calls),
      repeated: repeated.result,
      lower: lower.result,
      resent,
      next,
      found,
      ran: Array.filter(runs, (run) => run.seq === 11),
      seenAfter: seenAfter.result,
    }).toStrictEqual({
      seenBefore: 2,
      seenAt: ["Erasures.ArraySourcedPolicy@eu", "Erasures.ProbePolicy@eu", "Erasures.SinkPolicy@eu"],
      first: { before: 2, after: 10 },
      advancedAt: [{ namespace: "Erasures.LedgerAggregate@eu", name: "v-1" }],
      repeated: { before: 10, after: 10 },
      lower: { before: 10, after: 10 },
      resent: { version: 1 },
      next: { version: 11 },
      found: { version: 10, events: [1, 2], receipts: ["note:1", "note:2"], scheduled: ["remind:v-1"] },
      ran: [{ seq: 11, inbox: [11], seen: ["seen:Ledger/v-1:1", "seen:Ledger/v-1:11", "seen:Ledger/v-1:2"] }],
      seenAfter: 11,
    });
  }),
  { timeout: 120_000 },
);

test(
  "reads the seen high-water from the policies' markers, not the version, and advances an instance that never started",
  Effect.gen(function* () {
    const { eu } = yield* stack;
    const none = yield* getJson(`${eu}/seen/s-1`, Seen);
    yield* getJson(`${eu}/fill/s-1/3`, Version);
    const unseen = yield* getJson(`${eu}/seen/s-1`, Seen);
    yield* getJson(`${eu}/note/s-1/plain`, Version);
    yield* untilRun(
      `${eu}/runs/s-1`,
      Array.some((run) => run.seq === 4),
    );
    const seen = yield* getJson(`${eu}/seen/s-1`, Seen);

    const fresh = yield* getJson(`${eu}/advance/n-1/3`, Advanced);
    const freshNext = yield* getJson(`${eu}/note/n-1/plain`, Version);
    const negative = yield* getJson(`${eu}/advance/n-2/-1`, Died);
    const negativeNext = yield* getJson(`${eu}/note/n-2/plain`, Version);

    expect({
      none: none.result,
      unseen: unseen.result,
      seen: seen.result,
      fresh: fresh.result,
      freshNext,
      negative,
      negativeNext,
    }).toStrictEqual({
      none: 0,
      unseen: 0,
      seen: 4,
      fresh: { before: 0, after: 3 },
      freshNext: { version: 4 },
      negative: { died: "Error: A version is a non-negative integer, got -1" },
      negativeNext: { version: 1 },
    });
  }),
  { timeout: 120_000 },
);

test(
  "reads the seen high-water of a policy whose from is an array that lists the aggregate",
  Effect.gen(function* () {
    const { eu } = yield* stack;
    yield* getJson(`${eu}/fill/ta-1/2`, Version);
    yield* getJson(`${eu}/tally/ta-1`, Version);

    const seen = yield* getJson(`${eu}/seen/ta-1`, Seen).pipe(
      Effect.repeat({ schedule: Schedule.spaced("200 millis"), until: (answer) => answer.result === 3 }),
      Effect.timeout("30 seconds"),
      Effect.orElseSucceed(() => ({ result: -1, calls: [] })),
    );

    expect({
      seen: seen.result,
      seenAt: Function.pipe(
        callsFor("ta-1", seen.calls),
        Array.map((call) => call.namespace),
        Array.sort(Order.String),
      ),
    }).toStrictEqual({
      seen: 3,
      seenAt: ["Erasures.ArraySourcedPolicy@eu", "Erasures.ProbePolicy@eu", "Erasures.SinkPolicy@eu"],
    });
  }),
  { timeout: 60_000 },
);

test(
  "reads the last stored event at or below a seq: the event itself, an earlier one across an advance gap, and none after an erase",
  Effect.gen(function* () {
    const { eu } = yield* stack;
    yield* getJson(`${eu}/note/le-1/plain`, Version);
    yield* getJson(`${eu}/fill/le-1/2`, Version);
    yield* getJson(`${eu}/advance/le-1/6`, Advanced);
    yield* getJson(`${eu}/tally/le-1`, Version);

    const at = yield* Effect.forEach([1, 3, 5, 7, 9], (through) => getJson(`${eu}/last/le-1/${through}`, Last), {
      concurrency: 1,
    });

    yield* getJson(`${eu}/erase/le-1/3`, Erasure);

    const erased = yield* Effect.forEach([3, 6, 7], (through) => getJson(`${eu}/last/le-1/${through}`, Last), {
      concurrency: 1,
    });

    const refused = yield* getJson(`${eu}/last/le-1/0`, Died);
    const never = yield* getJson(`${eu}/last/le-2/4`, Last);

    expect({ at, erased, refused, never }).toStrictEqual({
      at: [
        storedAt(1, "Noted"),
        storedAt(3, "Filled"),
        storedAt(3, "Filled"),
        storedAt(7, "Tallied"),
        storedAt(7, "Tallied"),
      ],
      erased: [noEvent, noEvent, storedAt(7, "Tallied")],
      refused: { died: "Error: Erasure needs a positive integer seq, got 0" },
      never: noEvent,
    });
  }),
  { timeout: 60_000 },
);

test(
  "refuses at layer build a platform that layerDurableObjects did not build",
  Effect.gen(function* () {
    const refused = yield* Layer.build(DomainCloudflare.layerErasure.pipe(Layer.provide(Domain.InMemory))).pipe(
      Effect.as("built"),
      Effect.scoped,
      Effect.catchDefect((defect) => Effect.succeed(globalThis.String(defect))),
    );

    expect(refused).toBe("Error: DomainErasure needs the platform from layerDurableObjects");
  }),
);

const ViewErased = Schema.TaggedStruct("Erased", { inputs: Schema.Int });

const ViewBehind = Schema.TaggedStruct("Behind", { checkpoint: Schema.Int });

const ViewResult = Schema.Union([ViewErased, ViewBehind]);

const TrackerErasure = Schema.Struct({
  result: Schema.Struct({ history: Schema.Union([Erased, Behind]), view: ViewResult }),
  calls: Schema.Array(Call),
});

const ViewErasure = Schema.Struct({ result: ViewResult, calls: Schema.Array(Call) });

const TrackerShown = Schema.TaggedUnion({ Open: { latest: Schema.String }, Shut: {} });

type Progress = typeof Progress.Type;

const Progress = Schema.Struct({ state: TrackerShown.pipe(Schema.NullOr) });

const Seeded = Schema.Struct({
  result: Schema.Struct({ before: Schema.Int, after: Schema.Int }),
  calls: Schema.Array(Call),
});

const untilProgress = (url: string, shown: (state: Progress) => boolean) =>
  getJson(url, Progress).pipe(
    Effect.repeat({ schedule: Schedule.spaced("100 millis"), until: shown }),
    Effect.timeout("30 seconds"),
  );

const showsLatest = (latest: string) => (progress: Progress) =>
  Predicate.isTagged(progress.state, "Open") && progress.state.latest === latest;

test(
  "erases a view key's input log through the seq with the history, keeps its state, and a repeat erases nothing",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    yield* getJson(`${eu}/write/tr-1/alpha-tr1`, Version);
    yield* getJson(`${eu}/write/tr-1/beta-tr1`, Version);
    yield* getJson(`${eu}/write/tr-1/gamma-tr1`, Version);
    yield* untilProgress(`${eu}/progress/tr-1`, showsLatest("gamma-tr1"));

    const heldBefore = yield* heldBy({ url: eu, worker: euWorker, id: "tr-1", text: "alpha-tr1" });
    const erased = yield* getJson(`${eu}/tracker-erase/tr-1/2`, TrackerErasure);
    const heldAfter = yield* heldBy({ url: eu, worker: euWorker, id: "tr-1", text: "alpha-tr1" });
    const betaHeld = yield* heldBy({ url: eu, worker: euWorker, id: "tr-1", text: "beta-tr1" });
    const gammaHeld = yield* heldBy({ url: eu, worker: euWorker, id: "tr-1", text: "gamma-tr1" });
    const shown = yield* getJson(`${eu}/progress/tr-1`, Progress);
    const repeated = yield* getJson(`${eu}/tracker-erase/tr-1/2`, TrackerErasure);

    expect({
      heldBefore,
      erased: erased.result,
      erasedAt: callsFor("tr-1", erased.calls),
      heldAfter,
      betaHeld,
      gammaHeld,
      shown,
      repeated: repeated.result.view,
    }).toStrictEqual({
      heldBefore: ["Erasures.TrackerAggregate", "Erasures.TrackerProgressView"],
      erased: {
        history: Erased.make({ counts: { events: 2, receipts: 2, outbox: 0, scheduled: 0 } }),
        view: ViewErased.make({ inputs: 2 }),
      },
      erasedAt: [
        { namespace: "Erasures.TrackerAggregate@eu", name: "tr-1" },
        { namespace: "Erasures.TrackerProgressView@eu", name: "tr-1" },
      ],
      heldAfter: [],
      betaHeld: [],
      gammaHeld: ["Erasures.TrackerAggregate", "Erasures.TrackerProgressView"],
      shown: { state: TrackerShown.cases.Open.make({ latest: "gamma-tr1" }) },
      repeated: ViewErased.make({ inputs: 0 }),
    });
  }),
  { timeout: 120_000 },
);

test(
  "answers Behind and erases nothing while the view key has not applied the seq, and refuses a view that emits",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    yield* getJson(`${eu}/write/tb-1/alpha-tb1`, Version);
    yield* getJson(`${eu}/write/tb-1/beta-tb1`, Version);
    yield* untilProgress(`${eu}/progress/tb-1`, showsLatest("beta-tb1"));

    const ahead = yield* getJson(`${eu}/view-erase/tb-1/5`, ViewErasure);
    const held = yield* heldBy({ url: eu, worker: euWorker, id: "tb-1", text: "alpha-tb1" });
    const untouched = yield* getJson(`${eu}/view-erase/tb-none/1`, ViewErasure);
    const emitting = yield* getJson(`${eu}/view-erase/tb-1/1?emitting`, Died);

    expect({ ahead: ahead.result, held, untouched: untouched.result, emitting }).toStrictEqual({
      ahead: ViewBehind.make({ checkpoint: 2 }),
      held: ["Erasures.TrackerAggregate", "Erasures.TrackerProgressView"],
      untouched: ViewBehind.make({ checkpoint: 0 }),
      emitting: { died: "Error: View Emitting emits events; erasure erases only a view that emits none" },
    });
  }),
  { timeout: 120_000 },
);

test(
  "takes a view key out of the directory only in the named state, keeping only its checkpoint's stream name",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    yield* getJson(`${eu}/write/tu-open/text-tu-open`, Version);
    yield* untilProgress(`${eu}/progress/tu-open`, showsLatest("text-tu-open"));
    const open = yield* getJson(`${eu}/view-erase/tu-open/1?unlist`, ViewErasure);

    yield* getJson(`${eu}/write/tu-1/text-tu-1`, Version);
    yield* getJson(`${eu}/shut/tu-1`, Version);
    yield* untilProgress(`${eu}/progress/tu-1`, (progress) => Predicate.isTagged(progress.state, "Shut"));

    const heldBefore = yield* untilListed({
      url: eu,
      worker: euWorker,
      id: "tu-1",
      holders: ["Erasures.DomainDirectory[TrackerProgress]", "Erasures.DomainDirectory[Tracker]"],
    });

    const shut = yield* getJson(`${eu}/tracker-erase/tu-1/2?unlist`, TrackerErasure);
    const heldAfter = yield* heldBy({ url: eu, worker: euWorker, id: "tu-1" });
    const textHeld = yield* heldBy({ url: eu, worker: euWorker, id: "tu-1", text: "text-tu-1" });
    const shown = yield* getJson(`${eu}/progress/tu-1`, Progress);

    expect({
      open: open.result,
      openUnlistedAt: directoryCalls(open.calls),
      heldBefore,
      shut: shut.result.view,
      shutUnlistedAt: directoryCalls(shut.calls),
      heldAfter,
      textHeld,
      shown,
    }).toStrictEqual({
      open: ViewErased.make({ inputs: 1 }),
      openUnlistedAt: [],
      heldBefore: [
        "Erasures.DomainDirectory[TrackerProgress]",
        "Erasures.DomainDirectory[Tracker]",
        "Erasures.TrackerAggregate",
        "Erasures.TrackerProgressView",
      ],
      shut: ViewErased.make({ inputs: 2 }),
      shutUnlistedAt: ["Erasures.DomainDirectory@eu", "Erasures.DomainDirectory@eu"],
      heldAfter: ["Erasures.TrackerProgressView"],
      textHeld: [],
      shown: { state: TrackerShown.cases.Shut.make({}) },
    });
  }),
  { timeout: 120_000 },
);

/** Reports whether the TrackerProgress view key `id` stores its backfill id in its object's SQLite file. */
const viewKeyStoresId = Effect.fnUntraced(function* (target: WorkerTarget) {
  const named = yield* getJson(`${target.url}/objects/${target.id}`, Named);

  const view = yield* Effect.fromOption(
    Array.findFirst(named, (object) => object.route === "Erasures.TrackerProgressView"),
  );

  return yield* storesKey({ worker: target.worker, file: view.file, key: "bf:id" });
});

test(
  "a view key an unlisting erase took out of the directory stores no backfill id when a later event reaches it",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    const target = { url: eu, worker: euWorker, id: "vk-1" };
    yield* getJson(`${eu}/write/vk-1/text-vk-1`, Version);
    yield* getJson(`${eu}/shut/vk-1`, Version);
    yield* untilProgress(`${eu}/progress/vk-1`, (progress) => Predicate.isTagged(progress.state, "Shut"));
    yield* untilListed({ ...target, holders: ["Erasures.DomainDirectory[TrackerProgress]"] });
    const listed = yield* viewKeyStoresId(target);

    yield* getJson(`${eu}/tracker-erase/vk-1/2?unlist`, TrackerErasure);
    const erased = yield* viewKeyStoresId(target);

    // Upstream's view stores the id on any delivery that finds none.
    yield* getJson(`${eu}/write/vk-1/later-vk-1`, Version);
    yield* heldBy({ ...target, text: "later-vk-1" }).pipe(
      Effect.repeat({
        schedule: Schedule.spaced("100 millis"),
        until: (held) => Array.contains(held, "Erasures.TrackerProgressView"),
      }),
      Effect.timeout("30 seconds"),
    );
    const later = yield* viewKeyStoresId(target);

    expect({ listed, erased, later }).toStrictEqual({ listed: true, erased: false, later: false });
  }),
  { timeout: 120_000 },
);

test(
  "reads the seen high-water from the views keyed by the aggregate, and seeds a view to the advanced instance",
  Effect.gen(function* () {
    const { eu } = yield* stack;
    const none = yield* getJson(`${eu}/tracker-seen/ts-1`, Seen);
    yield* getJson(`${eu}/write/ts-1/one`, Version);
    yield* getJson(`${eu}/write/ts-1/two`, Version);
    yield* untilProgress(`${eu}/progress/ts-1`, showsLatest("two"));

    const seen = yield* getJson(`${eu}/tracker-seen/ts-1`, Seen);
    const advanced = yield* getJson(`${eu}/tracker-advance/ts-1/10`, Advanced);
    const seeded = yield* getJson(`${eu}/tracker-seed/ts-1`, Seeded);
    const seenSeeded = yield* getJson(`${eu}/tracker-seen/ts-1`, Seen);
    const next = yield* getJson(`${eu}/write/ts-1/three`, Version);
    const shown = yield* untilProgress(`${eu}/progress/ts-1`, showsLatest("three"));
    const seenAfter = yield* getJson(`${eu}/tracker-seen/ts-1`, Seen);
    const reseeded = yield* getJson(`${eu}/tracker-seed/ts-1`, Seeded);

    expect({
      none: none.result,
      seen: seen.result,
      seenAt: Function.pipe(
        callsFor("ts-1", seen.calls),
        Array.map((call) => call.namespace),
        Array.sort(Order.String),
      ),
      advanced: advanced.result,
      seeded: seeded.result,
      seededAt: Function.pipe(
        callsFor("ts-1", seeded.calls),
        Array.map((call) => call.namespace),
        Array.sort(Order.String),
      ),
      seenSeeded: seenSeeded.result,
      next,
      shown,
      seenAfter: seenAfter.result,
      reseeded: reseeded.result,
    }).toStrictEqual({
      none: 0,
      seen: 2,
      seenAt: ["Erasures.EmittingView@eu", "Erasures.TrackerProgressView@eu"],
      advanced: { before: 2, after: 10 },
      seeded: { before: 2, after: 10 },
      seededAt: ["Erasures.TrackerAggregate@eu", "Erasures.TrackerProgressView@eu"],
      seenSeeded: 10,
      next: { version: 11 },
      shown: { state: TrackerShown.cases.Open.make({ latest: "three" }) },
      seenAfter: 11,
      reseeded: { before: 11, after: 11 },
    });
  }),
  { timeout: 120_000 },
);
