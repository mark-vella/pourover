import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Order from "effect/Order";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Domain from "@alchemy.run/domain";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import { destroyUnlessKept } from "../Scenario.ts";
import { classesHolding } from "./classesHolding.ts";
import ErasureDefaultWorker from "./domain-erasure/default/worker.ts";
import ErasureEuWorker from "./domain-erasure/eu/worker.ts";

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

const Runs = Schema.Array(
  Schema.Struct({ seq: Schema.Int, inbox: Schema.Array(Schema.Int), seen: Schema.Array(Schema.String) }),
);

const getJson = <S extends Schema.Top>(url: string, schema: S) =>
  HttpClient.get(url).pipe(
    Effect.filterOrFail((response) => response.status === 200),
    Effect.flatMap((response) => response.json),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 40 }),
  );

const untilRun = (url: string, found: (runs: typeof Runs.Type) => boolean) =>
  getJson(url, Runs).pipe(
    Effect.repeat({ schedule: Schedule.spaced("100 millis"), until: found }),
    Effect.timeout("30 seconds"),
  );

const Hold = Schema.Struct({ state: Schema.Literals(["none", "armed", "waiting", "list", "fail"]) });

const Released = Schema.Struct({ released: Schema.Boolean });

const untilListingHeld = (url: string) =>
  getJson(url, Hold).pipe(
    Effect.repeat({ schedule: Schedule.spaced("100 millis"), until: ({ state }) => state === "waiting" }),
    Effect.timeout("30 seconds"),
  );

/** Commits an instance's first command, `Close`, and erases it with `unlist` while that commit's listing is held. */
const eraseDuringListing = Effect.fnUntraced(function* (url: string, id: string, outcome: "list" | "fail") {
  yield* getJson(`${url}/hold/${id}`, Hold);
  const closing = yield* Effect.forkChild(getJson(`${url}/close/${id}`, Version));
  yield* untilListingHeld(`${url}/holding/${id}`);

  const erased = yield* getJson(`${url}/erase/${id}/1?unlist`, Erasure);
  const released = yield* getJson(`${url}/release/${id}/${outcome}`, Released);
  const closed = yield* Fiber.join(closing);

  return { erased: erased.result, released, closed };
});

const callsFor = (id: string, calls: ReadonlyArray<typeof Call.Type>) =>
  Array.filter(calls, ({ name }) => name === id || name === `Ledger/${id}`);

const directoryCalls = (calls: ReadonlyArray<typeof Call.Type>) =>
  Array.filter(
    Array.map(calls, ({ namespace }) => namespace),
    (namespace) => String.startsWith("Erasures.DomainDirectory")(namespace),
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
  "takes an instance out of the backfill directory only in the named state, and a later send does not list it again",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    yield* getJson(`${eu}/fill/listed-open/1`, Version);
    const open = yield* getJson(`${eu}/erase/listed-open/1?unlist`, Erasure);
    const openHeld = yield* classesHolding(euWorker, "listed-open");

    yield* getJson(`${eu}/fill/listed-closed/1`, Version);
    yield* getJson(`${eu}/close/listed-closed`, Version);
    const closed = yield* getJson(`${eu}/erase/listed-closed/2?unlist`, Erasure);
    const closedHeld = yield* classesHolding(euWorker, "listed-closed");
    const repeated = yield* getJson(`${eu}/erase/listed-closed/2?unlist`, Erasure);
    const later = yield* getJson(`${eu}/fill/listed-closed/1`, Version);
    const laterHeld = yield* classesHolding(euWorker, "listed-closed");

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
      openHeld: ["Erasures.DomainDirectory", "Erasures.LedgerAggregate"],
      closed: Erased.make({ counts: { events: 2, receipts: 2, outbox: 0, scheduled: 0 } }),
      closedUnlistedAt: ["Erasures.DomainDirectory@eu"],
      closedHeld: [],
      repeated: Erased.make({ counts: { events: 0, receipts: 0, outbox: 0, scheduled: 0 } }),
      repeatedUnlistedAt: ["Erasures.DomainDirectory@eu"],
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
    const raced = yield* eraseDuringListing(eu, "overlapped-listing", "list");
    const listedHeld = yield* classesHolding(euWorker, "overlapped-listing");
    const later = yield* getJson(`${eu}/fill/overlapped-listing/1`, Version);
    const laterHeld = yield* classesHolding(euWorker, "overlapped-listing");

    expect({ ...raced, listedHeld, later, laterHeld }).toStrictEqual({
      erased: Erased.make({ counts: { events: 1, receipts: 1, outbox: 0, scheduled: 0 } }),
      released: { released: true },
      closed: { version: 1 },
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
    const raced = yield* eraseDuringListing(eu, "failed-listing", "fail");
    const failedHeld = yield* classesHolding(euWorker, "failed-listing");
    const later = yield* getJson(`${eu}/fill/failed-listing/1`, Version);
    const laterHeld = yield* classesHolding(euWorker, "failed-listing");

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
      Array.some(({ seen }) => seen.length === 3),
    );

    const first = yield* getJson(`${eu}/purge/i-1/3`, Purged);
    const second = yield* getJson(`${eu}/purge/i-1/3`, Purged);
    const next = yield* getJson(`${eu}/note/i-1/plain`, Version);

    const runs = yield* untilRun(
      `${eu}/runs/i-1`,
      Array.some(({ seq }) => seq === 4),
    );

    expect({
      first: first.result,
      addressed: callsFor("i-1", first.calls),
      second: second.result,
      next,
      ran: Array.filter(runs, ({ seq }) => seq === 4),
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
      Array.some(({ seen }) => seen.length === 1),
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
      Array.some(({ seen }) => seen.length === 2),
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
      Array.some(({ seq }) => seq === 11),
    );

    const seenAfter = yield* getJson(`${eu}/seen/v-1`, Seen);

    expect({
      seenBefore: seenBefore.result,
      seenAt: Array.sort(
        Array.map(callsFor("v-1", seenBefore.calls), ({ namespace }) => namespace),
        Order.String,
      ),
      first: first.result,
      advancedAt: callsFor("v-1", first.calls),
      repeated: repeated.result,
      lower: lower.result,
      resent,
      next,
      found,
      ran: Array.filter(runs, ({ seq }) => seq === 11),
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
      Array.some(({ seq }) => seq === 4),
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
      Effect.repeat({ schedule: Schedule.spaced("200 millis"), until: ({ result }) => result === 3 }),
      Effect.timeout("30 seconds"),
      Effect.orElseSucceed(() => ({ result: -1, calls: [] })),
    );

    expect({
      seen: seen.result,
      seenAt: Array.sort(
        Array.map(callsFor("ta-1", seen.calls), ({ namespace }) => namespace),
        Order.String,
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

const Progress = Schema.Struct({ state: Schema.NullOr(TrackerShown) });

const Seeded = Schema.Struct({
  result: Schema.Struct({ before: Schema.Int, after: Schema.Int }),
  calls: Schema.Array(Call),
});

const untilProgress = (url: string, shown: (state: typeof Progress.Type) => boolean) =>
  getJson(url, Progress).pipe(
    Effect.repeat({ schedule: Schedule.spaced("100 millis"), until: shown }),
    Effect.timeout("30 seconds"),
  );

const showsLatest = (latest: string) => (progress: typeof Progress.Type) =>
  progress.state?._tag === "Open" && progress.state.latest === latest;

test(
  "erases a view key's input log through the seq with the history, keeps its state, and a repeat erases nothing",
  Effect.gen(function* () {
    const { eu, euWorker } = yield* stack;
    yield* getJson(`${eu}/write/tr-1/alpha-tr1`, Version);
    yield* getJson(`${eu}/write/tr-1/beta-tr1`, Version);
    yield* getJson(`${eu}/write/tr-1/gamma-tr1`, Version);
    yield* untilProgress(`${eu}/progress/tr-1`, showsLatest("gamma-tr1"));

    const heldBefore = yield* classesHolding(euWorker, "alpha-tr1");
    const erased = yield* getJson(`${eu}/tracker-erase/tr-1/2`, TrackerErasure);
    const heldAfter = yield* classesHolding(euWorker, "alpha-tr1");
    const betaHeld = yield* classesHolding(euWorker, "beta-tr1");
    const gammaHeld = yield* classesHolding(euWorker, "gamma-tr1");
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
    const held = yield* classesHolding(euWorker, "alpha-tb1");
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
    yield* untilProgress(`${eu}/progress/tu-1`, (progress) => progress.state?._tag === "Shut");
    const heldBefore = yield* classesHolding(euWorker, "tu-1");
    const shut = yield* getJson(`${eu}/tracker-erase/tu-1/2?unlist`, TrackerErasure);
    const heldAfter = yield* classesHolding(euWorker, "tu-1");
    const textHeld = yield* classesHolding(euWorker, "text-tu-1");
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
      heldBefore: ["Erasures.DomainDirectory", "Erasures.TrackerAggregate", "Erasures.TrackerProgressView"],
      shut: ViewErased.make({ inputs: 2 }),
      shutUnlistedAt: ["Erasures.DomainDirectory@eu", "Erasures.DomainDirectory@eu"],
      heldAfter: ["Erasures.TrackerProgressView"],
      textHeld: [],
      shown: { state: TrackerShown.cases.Shut.make({}) },
    });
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
      seenAt: Array.sort(
        Array.map(callsFor("ts-1", seen.calls), ({ namespace }) => namespace),
        Order.String,
      ),
      advanced: advanced.result,
      seeded: seeded.result,
      seededAt: Array.sort(
        Array.map(callsFor("ts-1", seeded.calls), ({ namespace }) => namespace),
        Order.String,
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
