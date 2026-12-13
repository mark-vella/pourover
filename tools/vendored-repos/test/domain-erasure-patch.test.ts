import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { ambiguity, ambiguousAnchors } from "./support/ambiguousAnchors.ts";

const review =
  "The vendored Domain host, platform contract or backfill mentions erasing, restoring, rewriting or unlisting " +
  "stored history in a way the Domain patch has not reviewed, so a release may ship its own erasure. Do not delete " +
  "the patch on this signal. Compare the upstream API with DomainErasure in the Domain patch: one storage " +
  "transaction per object, Behind below `through`, kept version, state and seen markers, schedule cancels by exact " +
  "name that also drop each job's token, arming and retention index rows, a seen high-water per source over every " +
  "policy and view of the model that reads it, a version that only moves up and keeps live consumers live, a read " +
  "of the last stored event at or below a seq, an instance and its policies taken out of the backfill directory in " +
  "a named state, a view key's input log erased and its state seeded from its aggregate, and the platform's own " +
  "jurisdiction. Then run `pnpm --filter @pourover/infra exec vitest run test/local/domain-erasure.test.ts` against " +
  "it, and remove only the erasure hunks. If upstream added nothing of the kind, review the new mentions and update " +
  "`reviewedMentions` with the reason.";

const unlisting =
  "The vendored Domain backfill no longer lists, forwards or registers an object the way the Domain patch's " +
  "`unlistInState` assumes. Re-derive `listedKey` and `childOf` beside `directoryObject`, `markUnlisted`, `keepId` " +
  'and the take-back in `ensureRegistered`, and the policy rows the erase walks (`registryName("Policy", …)` under ' +
  "the source's stream), from the new source, then run `pnpm --filter @pourover/infra exec vitest run " +
  "test/local/domain-erasure.test.ts` and `test/local/account-deletion.test.ts`.";

const backfillListing = [
  "const enc = encodeURIComponent;",
  "const refKey = (ref: SourceRef) => `${enc(ref.source)}:${enc(ref.id)}`;",
  "const key = `i:${refKey(ref)}`;",
  'if (yield* storage.get("split")) return childFor(path, ref);',
  "`${ref.source}:${hashOf(ref).slice(0, digitsOf(path).length + 1)}`",
  "`${ref.source}:${hashOf(ref).slice(0, depth)}`",
  'const digitsOf = (path: string) => path.slice(path.indexOf(":") + 1);',
];

const hostRegistration = [
  'const ID_KEY = "bf:id";',
  'if (yield* state.storage.get<boolean>("registered")) return;',
  "yield* net.node.register(Backfill.leafOf(ref), ref);",
  "yield* state.storage.put({ registered: true, [ID_KEY]: ref.id });",
  // A policy lists its object under the delivery's key, which an unkeyed policy's kernel route sets to the stream.
  'const registryName = (kind: "Policy" | "Stream" | "Projection" | "Workflow", name: string) =>\n  `${name}${kind}`;',
  'source: registryName("Policy", kit.name),\n            id: delivery.key,',
];

const kernelPolicyKey = "(input) => [{ key: input.stream }]";

const viewsFirst =
  "The vendored Domain kernel or host may no longer deliver an aggregate event to its views before its policies. " +
  "The Domain patch's view erase relies on that order: CaseErasure erases a client's ClientProgress input log only " +
  "after the view's delivery of the same seq left the aggregate's outbox. If a policy row can drain first, an erase " +
  "deletes the view's undelivered outbox row, eraseView answers Behind on every redelivery, the client's CaseErasure " +
  "inbox stays held, and a deletion never reaches DeleteAuthUser. Re-derive the order from Kernel.ts (each view's " +
  '`subscribe` call before `subscribeConsumer("policy", …)`, `subscribe` appending, `fanOut` in subscriber order) and the host\'s `queue` (rows staged ' +
  "in that order and drained in key order, stopping at a failed row). Before relaxing this guard, add a " +
  "domain-erasure.test.ts case that fails a view delivery mid-erase and recovers.";

const viewSubscription = '        subscribe(name, tag, {\n          kind: "view",';

const policySubscription = '    subscribeConsumer("policy", owner,';

const kernelOrder = [
  viewSubscription,
  policySubscription,
  "    list.push(subscriber);",
  "    for (const subscriber of subscribers.get(delivery.origin)?.get(delivery.tag) ?? []) {",
];

const queueOrder = [
  "        rows.map((row, index) => [`${prefix}${pad(last - rows.length + index + 1)}`, row]),",
  "        const rows = yield* state.storage.list<Row>({ prefix, limit: 128 });\n" +
    "        if (rows.size === 0) return false;\n" +
    "        for (const [key, row] of rows) {\n" +
    "          if ((yield* Clock.currentTimeMillis) - started >= PASS_MS) return true;\n" +
    "          yield* process(row);\n" +
    "          yield* state.storage.delete(key);",
];

const erasingWords = [
  "erase",
  "rewrite",
  "purge",
  "forget",
  "compact",
  "redact",
  "prune",
  "truncate",
  "restore",
  "rewind",
  "advanceVersion",
  "seenThrough",
  "lastEventThrough",
  "unlist",
  "unregister",
];

const atWordStart = (words: ReadonlyArray<string>) => new RegExp(`\\b(${Array.join(words, "|")})`, "giu");

// Upstream's Platform.ts already says `seed` for a Story's given history, so it is matched only as `seedView` there.
const hostErasure = atWordStart([...erasingWords, "seed"]);

const contractErasure = atWordStart([...erasingWords, "seedView"]);

/** How often each erasing word starts a word in a file, in lower case: a new or changed count is a new mention. */
const mentions = (text: string, words: RegExp) =>
  Record.map(
    Array.groupBy(
      Array.map(Array.fromIterable(String.matchAll(text, words)), ([found]) => String.toLowerCase(found)),
      Function.identity,
    ),
    Array.length,
  );

// The erasing words beta.88 already says, reviewed against DomainErasure (docs/guides/domain-jurisdiction-patch.md,
// sections 5 and 6). None erases through a seq and keeps the state: `Domain.Rewrite` replaces or removes events and,
// with `delete`, every event and the state, and views follow through revisions; `Domain.Compaction` replaces a
// history with a roll-up and archives it; retention `prune`s receipts, seen markers and cancelled names past their
// window; `seed` is an import's `kit.seed`; and D1KeyStore's `restore` is D1 Time Travel restoring a key store.
const reviewedMentions: globalThis.Record<string, globalThis.Record<string, number>> = {
  "DurableObjects.ts": { compact: 54, prune: 12, rewrite: 104, seed: 3 },
  "Cloudflare/D1KeyStore.ts": { restore: 1 },
  "Platform.ts": { compact: 18, rewrite: 48 },
};

const keyWrites =
  "The vendored Domain host no longer writes a storage key exactly where the Domain patch's erase reads it. The " +
  "patch's DomainErasure lists and deletes rows by these prefixes, and the lines below are outside every hunk, so " +
  "the patch still applies after a rename while the erase silently finds nothing: it cancels no timer, purges no " +
  "inbox row or erases no input log, and reports success. For each erase call listed, re-derive the key it reads in " +
  "the Domain patch from the new source, then run `pnpm --filter @pourover/infra exec vitest run " +
  "test/local/domain-erasure.test.ts`, `test/local/case-erasure-ledger.test.ts` and " +
  "`test/local/account-deletion.test.ts` and `pnpm --filter @pourover/backend exec vitest run " +
  "test/onboarding/case-erasure-ledger.test.ts`, and update the anchors here.";

// The upstream lines that write each key the patch's DomainErasure reads or deletes, by the erase call that reads it.
const storageKeyWrites: globalThis.Record<string, ReadonlyArray<string>> = {
  "eraseHistory and lastEventThrough (event:<seq>)": [
    "result.events.map((event) => [`event:${pad(event.envelope.seq)}`, event]),",
  ],
  "eraseHistory (receipt:<command id>)": [
    "          `receipt:${meta.commandId}`,\n" +
      "          storedResult(result.version, result.events.length, result.reply, meta.fingerprint),",
  ],
  "eraseHistory's receipt and cancelScheduled's index rows (aged:<kind>:<stamp>:<key> and aged-at:<key>)": [
    'const agedStamp = (at: number) => at.toString().padStart(16, "0");',
    "`aged:${kind}:${agedStamp(at)}:${key}`;",
    "const agedAtKey = (key: string) => `aged-at:${key}`;",
  ],
  "eraseHistory's cancelScheduled (armed:<name> and scheduled:<name>)": [
    "yield* state.storage.put(`armed:${name}`, { commandId: meta.commandId, at });\n" +
      "        yield* state.storage.put(`scheduled:${name}`, token);",
  ],
  "eraseHistory and purgeInbox (outbox:<seq> and inbox:<seq>)": [
    "const prefix = `${name}:`;",
    'const outbox = yield* queue<Delivery>("outbox", kit.deliver);\n  /** Index a receipt',
    'const inbox = yield* queue<Delivery>("inbox", kit.run);',
  ],
  "purgeInbox and seenThrough (seen:<source>:<seq>)": [
    "const id = `${delivery.source}:${delivery.seq}`;",
    "yield* state.storage.put(`seen:${id}`, true);",
  ],
  "eraseView (in:<position>)": ["log[`in:${pad(inputs + index + 1)}`] = input;"],
};

/** Each erase call whose key-writing lines the host no longer holds, with those lines, and every ambiguous anchor. */
const keyWriteGaps = (host: string) => ({
  missing: Record.filter(
    Record.map(storageKeyWrites, (anchors) => Array.filter(anchors, (anchor) => !String.includes(anchor)(host))),
    Array.isReadonlyArrayNonEmpty,
  ),
  ambiguous: ambiguousAnchors(host, Array.flatten(Record.values(storageKeyWrites))),
});

const idWriters =
  "The vendored Domain host writes the backfill id (`bf:id`, `ID_KEY`) on a line the Domain patch has not reviewed. " +
  "The patch's unlisting erase deletes `bf:id` and sets the id-free `bf:unlisted` mark, so a deleted user's id " +
  "never returns; a writer that does not check that mark stores the id again after a deletion. The patch routes " +
  "every writer through `keepId`, and the listing's own through the mark check in `ensureRegistered`. For each new " +
  "or changed writer, do the same in the erasure hunks, add a `domain-erasure.test.ts` case that redelivers to an " +
  "unlisted instance or key and finds no `bf:id`, run it with `test/local/account-deletion.test.ts`, and only then " +
  "update this list.";

// Every line of the unpatched host that writes the backfill id, in source order: `ensureRegistered`,
// `listAfterCommit`, and the view's `filled`, `receive`, `bfStart`, `bfPush` and `bfConsumerReady`.
const reviewedIdWriters = [
  "DurableObjects.ts: yield* state.storage.put({ registered: true, [ID_KEY]: ref.id });",
  "DurableObjects.ts: yield* state.storage.put({ [ID_KEY]: id });",
  "DurableObjects.ts: yield* state.storage.put(ID_KEY, key);",
  "DurableObjects.ts: yield* state.storage.put({ [ID_KEY]: key });",
  "DurableObjects.ts: yield* state.storage.put(ID_KEY, key);",
  "DurableObjects.ts: yield* state.storage.put(ID_KEY, key);",
  "DurableObjects.ts: yield* state.storage.put(ID_KEY, key);",
];

// The id's key in any spelling: the constant, or `bf:id` in single, double or backtick quotes.
const idKey = /ID_KEY|bf:id/u;

// A read through the object's storage or, in the Cloudflare router, its raw storage (`raw.get<string>(ID_KEY)`).
const readsTheId = /\.get(<[^>]*>)?\((ID_KEY|["'`]bf:id["'`])\)/u;

// The key's declarations: the host's own and the Cloudflare router's export.
const declaresTheId = new Set(['const ID_KEY = "bf:id";', 'export const ID_KEY = "bf:id";']);

const writesStorage = /\.put\b/u;

/** Every line, by file, that names the backfill id but neither declares it nor only reads it. */
const backfillIdWriters = (files: globalThis.Record<string, string>) =>
  Array.flatMap(Record.toEntries(files), ([file, source]) =>
    Function.pipe(
      String.split(source, "\n"),
      Array.map(String.trim),
      Array.filter((line) => idKey.test(line)),
      Array.filter((line) => !declaresTheId.has(line) && (!readsTheId.test(line) || writesStorage.test(line))),
      Array.map((line) => `${file}: ${line}`),
    ),
  );

const unreviewedKeys =
  "The vendored Domain host or backfill spells a storage key the Domain patch's erasure review has not seen, or no " +
  "longer spells one it has. A new key family may hold a user's id, or a value that names it, which an unlisting " +
  "erase would leave behind after a deletion. For each key listed, read where the host writes it and decide what an " +
  "erase of a deleted user's instance must do with it: erase it in the erasure hunks, keep it on purpose and say so " +
  "in `docs/guides/domain-jurisdiction-patch.md` section 5, or note that it holds no id. Then run `pnpm --filter " +
  "@pourover/infra exec vitest run test/local/domain-erasure.test.ts` and update `reviewedKeys` with that decision.";

/**
 * What an unlisting erase of a deleted user's instance does with a key: `erased` deletes it; `kept` keeps a value
 * that holds or names the id on purpose (section 5 of the guide lists it); `id-free` holds no id; `backfill` exists
 * only while a deploy's backfill or layout migration runs, and is not erased; `unused` is written only by a Domain
 * feature Pourover does not use (rewrites, compaction, decisions, projections, streams, emitting views, sealing);
 * `not a key` is a spelling the scan matches that names a job, a callback, an object or a Workflow instance.
 */
type KeyReview = "erased" | "kept" | "id-free" | "backfill" | "unused" | "not a key";

// Every key, key head (`event:…`) or computed key (`[stateKey(target)]`) the vendored host's files and backfill spell,
// as `spelledKeys` finds them, reviewed against the erasure hunks of the beta.88 patch.
const reviewedKeys: globalThis.Record<string, KeyReview> = {
  "[ID_KEY]": "erased",
  "[INTAKE + delivery.source]": "unused",
  "[TAKEN + delivery.source]": "unused",
  "[backfillKey(target)]": "backfill",
  "[caughtKey(target)]": "backfill",
  "[className]": "backfill",
  "[doneKey(target)]": "backfill",
  "[feedKey(target, stream)]": "backfill",
  "[fromKey(target)]": "backfill",
  "[heldKey(key)]": "backfill",
  "[key(id)]": "backfill",
  // A consumer's buffered delivery while it backfills, and a directory node's row, which `i:…` reviews.
  "[key]": "backfill",
  "[kickedKey(target)]": "backfill",
  "[pageKey(target, n)]": "backfill",
  "[pullingKey(target, stream)]": "backfill",
  "[skipKey(target)]": "backfill",
  "[starvedKey(target, stream)]": "backfill",
  "[stateKey(target)]": "backfill",
  // Spelled as the first argument of a `put`.
  "[agedScanKey(kind)]": "kept",
  "[jobKey(id)]": "id-free",
  // A consumer's keys to tell while it backfills.
  "[keys]": "backfill",
  "[lease]": "id-free",
  // A view key's `in:…` input rows.
  "[log]": "erased",
  "[outcomeKey(txId)]": "unused",
  "[revisionRow(delivery.source, delivery.seq)]": "unused",
  // A rewrite's `revised:…` row and a revised view input.
  "[row]": "unused",
  // An emitting view's `entry:…` rows, and a source's `bf:q:…` messages while a backfill runs.
  "[rows]": "backfill",
  "[waiting]": "unused",
  "aged-at:…": "erased",
  // The receipts' and cancelled names' index rows are erased; the deliveries' rows beside each kept `seen:` stay.
  "aged:…": "kept",
  // A pre-stamp instance's scan cursor, which can be a receipt key.
  "aged-scan:…": "kept",
  "armed:…": "erased",
  "bf-merge:…": "not a key",
  "bf-scan:…": "not a key",
  "bf:asked:…": "backfill",
  "bf:b:…": "backfill",
  "bf:c:…": "backfill",
  "bf:caught:…": "backfill",
  "bf:done:…": "backfill",
  "bf:f:…": "backfill",
  "bf:from:…": "backfill",
  "bf:h:…": "backfill",
  "bf:job:…": "id-free",
  "bf:kick:…": "backfill",
  "bf:p:…": "backfill",
  "bf:q-lease": "backfill",
  "bf:q:…": "backfill",
  "bf:retry:…": "backfill",
  "bf:sc:…": "backfill",
  "bf:sk:…": "backfill",
  "bf:tick": "id-free",
  "bf:tick-progress": "id-free",
  "bf:x:…": "backfill",
  "c:…": "id-free",
  "callback domain:${name}": "id-free",
  "callback domain:backfill": "id-free",
  "callback domain:compact": "unused",
  "callback domain:projection": "unused",
  "callback domain:rewrite": "unused",
  // A scheduled command's job carries the command; the erase cancels it.
  "callback domain:schedule": "erased",
  "callback domain:settle": "unused",
  "callback domain:verdicts": "id-free",
  "ckpt:…": "unused",
  compacted: "unused",
  compacting: "unused",
  "decided:…": "unused",
  "dev:…": "not a key",
  "domain:…": "not a key",
  "drain-progress": "unused",
  "drive:…": "not a key",
  "entry:…": "unused",
  "event:…": "erased",
  "from:…": "unused",
  // A directory node's row, walked out by the erase and by a listing's take-back.
  "i:…": "erased",
  "in-pruned": "id-free",
  "in-seq": "id-free",
  "in:…": "erased",
  "intake:…": "unused",
  intent: "unused",
  key: "unused",
  linked: "id-free",
  live: "backfill",
  // The aggregate's state and version, kept as the tombstone; a deleted state holds no profile.
  meta: "kept",
  "mg:page:…": "backfill",
  "mg:skip:…": "backfill",
  "mg:why:…": "backfill",
  "n:…": "backfill",
  "node:…": "not a key",
  "p:…": "backfill",
  "page:…": "not a key",
  pushed: "backfill",
  "queue inbox": "erased",
  "queue outbox": "erased",
  reached: "unused",
  readied: "backfill",
  ready: "backfill",
  "receipt:…": "erased",
  registered: "id-free",
  "relay:…": "not a key",
  removed: "unused",
  "rev-n": "unused",
  "rev-wait:…": "unused",
  "rev:…": "unused",
  "revised:…": "unused",
  revs: "unused",
  routed: "id-free",
  "run:…": "not a key",
  "rw-job": "unused",
  "rw:…": "unused",
  "s:…": "backfill",
  scanned: "backfill",
  "scheduled:…": "erased",
  "seen:…": "kept",
  "settled:…": "unused",
  "skips:…": "not a key",
  // A view key's state, checkpoints and last command id per source, kept as the tombstone.
  snapshot: "kept",
  split: "id-free",
  "taken:…": "unused",
  "tx:…": "unused",
};

// How a file spells a key: a template literal's head before its first interpolation, a string literal that ends in a
// colon, the string key of a `put`, each key of an object `put`, the name or call a `put` takes first, such as
// `put(ID_KEY, id)` or `put(jobKey(id), job)`, a queue's name, and a callback's name.
const templateHead = /`([a-z~][\w~.-]*(?::[\w.-]*)*:)\$\{/gu;

const prefixLiteral = /"([a-z~][\w~-]*(?::[\w-]*)*:)"/gu;

const putKey = /\.put(?:<[^>]*>)?\(\s*"([^"]+)"/gu;

const putObject = /\.put(?:<[^>]*>)?\(\s*\{([^}]*)\}/gu;

const objectKey = /(?:^|,)\s*("?[\w:~-]+"?|\[[^\]]+\])\s*:/gu;

const putName = /\.put(?:<[^>]*>)?\(\s*([A-Za-z_$][\w$.]*(?:\([^()]*\))?)\s*[,)]/gu;

const queueName = /queue<\w+>\(\s*"(\w+)"/gu;

const callbackName = /makeCallback\(\s*(?:"([^"]+)"|`([^`]+)`)/gu;

const groups = (text: string, pattern: RegExp, name: (match: RegExpMatchArray) => string | undefined) =>
  Array.filter(Array.map(Array.fromIterable(String.matchAll(text, pattern)), name), Predicate.isString);

/** Every key the host's files and the backfill spell, sorted: see `reviewedKeys` for what each spelling is. */
const spelledKeys = (files: globalThis.Record<string, string>) =>
  Function.pipe(
    Record.values(Record.remove(files, "Platform.ts")),
    Array.flatMap((text) => [
      ...groups(text, templateHead, ([, head]) => (head === undefined ? undefined : `${head}…`)),
      ...groups(text, prefixLiteral, ([, head]) => (head === undefined ? undefined : `${head}…`)),
      ...groups(text, putKey, ([, key]) => key),
      ...Array.flatMap(
        groups(text, putObject, ([, entries]) => entries),
        (entries) =>
          groups(entries, objectKey, ([, key]) => (key === undefined ? undefined : String.replaceAll('"', "")(key))),
      ),
      ...groups(text, putName, ([, name]) => (name === undefined ? undefined : `[${name}]`)),
      ...groups(text, queueName, ([, name]) => (name === undefined ? undefined : `queue ${name}`)),
      ...groups(text, callbackName, ([, quoted, template]) => {
        const name = quoted ?? template;

        return name === undefined ? undefined : `callback ${name}`;
      }),
    ]),
    Array.dedupe,
    Array.sort(String.Order),
  );

/** The spelled keys `reviewedKeys` does not list, and the listed keys no file spells any more. */
const keyReviewGaps = (files: globalThis.Record<string, string>) => {
  const spelled = spelledKeys(files);
  const reviewed = Record.keys(reviewedKeys);

  return {
    unreviewed: Array.filter(spelled, (key) => !Array.contains(reviewed, key)),
    gone: Array.filter(Array.sort(reviewed, String.Order), (key) => !Array.contains(spelled, key)),
  };
};

const domainSource = Effect.gen(function* () {
  const path = yield* Path.Path;

  return yield* path.fromFileUrl(new URL("../../../repos/alchemy/packages/domain/src/", import.meta.url));
});

/** The vendored host's files: `DurableObjects.ts` and every TypeScript file under `Cloudflare/`. */
const hostFileNames = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const source = yield* domainSource;
  const adapterEntries = yield* fs.readDirectory(path.join(source, "Cloudflare"), { recursive: true });

  const adapterFiles = Array.filter(adapterEntries, (entry) => String.endsWith(".ts")(entry));

  return ["DurableObjects.ts", ...Array.map(adapterFiles, (entry) => path.join("Cloudflare", entry))];
});

/** The files the erasure guards read, by path under `domain/src`: the host's, the platform contract and the backfill. */
const vendoredDomainFiles = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const source = yield* domainSource;
  const hostFiles = yield* hostFileNames;

  const files = yield* Effect.forEach(
    [...hostFiles, "Platform.ts", "Backfill.ts"],
    (file) => Effect.map(fs.readFileString(path.join(source, file)), (text) => [file, text] as const),
    { concurrency: 1 },
  );

  return Record.fromEntries(files);
});

const vendoredHost = Effect.gen(function* () {
  const files = yield* vendoredDomainFiles;

  return yield* Effect.fromOption(Record.get(files, "DurableObjects.ts"));
});

describe("@alchemy.run/domain erasure patch", () => {
  it.layer(NodeServices.layer)((withFiles) => {
    withFiles.effect("is still needed: the vendored host, platform and backfill have no erase or restore", () =>
      Effect.gen(function* () {
        const files = yield* vendoredDomainFiles;
        const hostFiles = yield* hostFileNames;

        const found = Record.filter(
          Record.map(files, (text, file) =>
            mentions(text, Array.contains(hostFiles, file) ? hostErasure : contractErasure),
          ),
          (counts) => Record.size(counts) > 0,
        );

        expect(found, review).toStrictEqual(reviewedMentions);
      }),
    );

    withFiles.effect("unlists as the vendored backfill lists: directory rows, split forwarding and registration", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        const packages = yield* path.fromFileUrl(new URL("../../../repos/alchemy/packages/", import.meta.url));
        const backfill = yield* fs.readFileString(path.join(packages, "domain/src/Backfill.ts"));
        const host = yield* fs.readFileString(path.join(packages, "domain/src/DurableObjects.ts"));
        const kernel = yield* fs.readFileString(path.join(packages, "domain/src/Kernel.ts"));

        expect(
          {
            backfill: Array.filter(backfillListing, (line) => !String.includes(line)(backfill)),
            host: Array.filter(hostRegistration, (line) => !String.includes(line)(host)),
            kernel: String.includes(kernelPolicyKey)(kernel),
          },
          unlisting,
        ).toStrictEqual({ backfill: [], host: [], kernel: true });
      }),
    );

    withFiles.effect(
      "relies on the vendored kernel staging an event's view deliveries before its policy deliveries",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;

          const packages = yield* path.fromFileUrl(new URL("../../../repos/alchemy/packages/", import.meta.url));
          const kernel = yield* fs.readFileString(path.join(packages, "domain/src/Kernel.ts"));
          const host = yield* fs.readFileString(path.join(packages, "domain/src/DurableObjects.ts"));

          expect(
            { kernel: ambiguousAnchors(kernel, kernelOrder), queue: ambiguousAnchors(host, queueOrder) },
            ambiguity,
          ).toStrictEqual({ kernel: [], queue: [] });

          // A missing subscription reads as -1, as the native indexOf answered; `kernel` above names it.
          const positionInKernel = (line: string) => Option.getOrElse(String.indexOf(line)(kernel), () => -1);

          expect(
            {
              kernel: Array.filter(kernelOrder, (line) => !String.includes(line)(kernel)),
              viewsBeforePolicies: positionInKernel(viewSubscription) < positionInKernel(policySubscription),
              queue: Array.filter(queueOrder, (line) => !String.includes(line)(host)),
            },
            viewsFirst,
          ).toStrictEqual({ kernel: [], viewsBeforePolicies: true, queue: [] });
        }),
    );
    withFiles.effect("finds, in the vendored host, every line that writes a key the erase reads", () =>
      Effect.gen(function* () {
        const host = yield* vendoredHost;

        expect(keyWriteGaps(host), keyWrites).toStrictEqual({ missing: {}, ambiguous: [] });
      }),
    );

    withFiles.effect("fails on a copy of the host whose `armed:` key is renamed", () =>
      Effect.gen(function* () {
        const host = yield* vendoredHost;

        const renamed = String.replaceAll("`armed:", "`arming:")(host);

        expect(keyWriteGaps(renamed).missing).toStrictEqual({
          "eraseHistory's cancelScheduled (armed:<name> and scheduled:<name>)": [
            "yield* state.storage.put(`armed:${name}`, { commandId: meta.commandId, at });\n" +
              "        yield* state.storage.put(`scheduled:${name}`, token);",
          ],
        });
      }),
    );

    withFiles.effect("finds, in the vendored host and backfill, only storage keys the erasure review has seen", () =>
      Effect.gen(function* () {
        const files = yield* vendoredDomainFiles;

        expect(keyReviewGaps(files), unreviewedKeys).toStrictEqual({ unreviewed: [], gone: [] });
      }),
    );

    withFiles.effect("fails on a copy of the host that writes a new key family", () =>
      Effect.gen(function* () {
        const files = yield* vendoredDomainFiles;

        const write = "yield* state.storage.put(`by-command:${meta.commandId}`, receipt);";

        const extended = yield* Effect.fromOption(
          Record.modify(files, "DurableObjects.ts", (source) => `${source}\n${write}`),
        );

        expect(keyReviewGaps(extended)).toStrictEqual({ unreviewed: ["by-command:…"], gone: [] });
      }),
    );

    withFiles.effect("fails on a copy of the host that writes a new key under a named constant", () =>
      Effect.gen(function* () {
        const files = yield* vendoredDomainFiles;

        const write = 'const OWNER_KEY = "bf:owner";\nyield* state.storage.put(OWNER_KEY, ref.id);';

        const extended = yield* Effect.fromOption(
          Record.modify(files, "DurableObjects.ts", (source) => `${source}\n${write}`),
        );

        expect(keyReviewGaps(extended)).toStrictEqual({ unreviewed: ["[OWNER_KEY]"], gone: [] });
      }),
    );

    withFiles.effect("finds no line of the vendored host that writes the backfill id beyond the reviewed ones", () =>
      Effect.gen(function* () {
        const files = yield* vendoredDomainFiles;

        expect(backfillIdWriters(files), idWriters).toStrictEqual(reviewedIdWriters);
      }),
    );

    withFiles.effect("fails on a copy of the host with one more line that writes the backfill id", () =>
      Effect.gen(function* () {
        const files = yield* vendoredDomainFiles;

        const extended = yield* Effect.fromOption(
          Record.modify(
            files,
            "DurableObjects.ts",
            String.replace(
              'const ID_KEY = "bf:id";',
              'const ID_KEY = "bf:id";\nconst save = (id: string) => state.storage.put({ [ID_KEY]: id });',
            ),
          ),
        );

        expect(backfillIdWriters(extended)).toStrictEqual([
          "DurableObjects.ts: const save = (id: string) => state.storage.put({ [ID_KEY]: id });",
          ...reviewedIdWriters,
        ]);
      }),
    );

    withFiles.effect("fails on a copy of the host that writes the backfill id on a line that also reads it", () =>
      Effect.gen(function* () {
        const files = yield* vendoredDomainFiles;

        const resave = "state.storage.get(ID_KEY).pipe(Effect.andThen((id) => state.storage.put(ID_KEY, id)));";

        const extended = yield* Effect.fromOption(
          Record.modify(
            files,
            "DurableObjects.ts",
            String.replace('const ID_KEY = "bf:id";', `const ID_KEY = "bf:id";\n${resave}`),
          ),
        );

        expect(backfillIdWriters(extended)).toStrictEqual([`DurableObjects.ts: ${resave}`, ...reviewedIdWriters]);
      }),
    );

    withFiles.effect("fails on a copy of the backfill that writes the backfill id under a template literal key", () =>
      Effect.gen(function* () {
        const files = yield* vendoredDomainFiles;

        const write = "yield* state.storage.put(`bf:id`, ref.id);";

        const extended = yield* Effect.fromOption(
          Record.modify(files, "Backfill.ts", (source) => `${source}\n${write}`),
        );

        expect(backfillIdWriters(extended)).toStrictEqual([...reviewedIdWriters, `Backfill.ts: ${write}`]);
      }),
    );

    withFiles.effect("fails on a copy of another host file that writes the backfill id", () =>
      Effect.gen(function* () {
        const files = yield* vendoredDomainFiles;

        const write = 'yield* state.storage.put("bf:id", ref.id);';

        const extended = yield* Effect.fromOption(
          Record.modify(files, "Cloudflare/index.ts", (source) => `${source}\n${write}`),
        );

        expect(backfillIdWriters(extended)).toStrictEqual([...reviewedIdWriters, `Cloudflare/index.ts: ${write}`]);
      }),
    );
  });
});
