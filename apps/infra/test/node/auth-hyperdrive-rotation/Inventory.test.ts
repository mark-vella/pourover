import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { describe, expect, it } from "@effect/vitest";

import {
  InventoryFailed,
  cloudflareInventory,
  hyperdriveConfig,
  remainingCloudflare,
  scriptPresence,
  workerBindings,
} from "../../auth-hyperdrive-rotation/Inventory.ts";
import {
  type Account,
  type Behaviour,
  type Fault,
  bodyCanary,
  tokenCanary,
  unrelated,
  withSyntheticCloudflare,
} from "./SyntheticCloudflare.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const run = Effect.fnUntraced(function* <A, E>(
  effect: Effect.Effect<A, E, Effect.Services<typeof cloudflareInventory>>,
  account: Account,
  faults: ReadonlyMap<string, Fault> = new Map(),
  behaviour?: Behaviour,
) {
  const state = yield* Ref.make(account);
  const injected = yield* Ref.make(faults);

  return yield* effect.pipe(withSyntheticCloudflare(state, injected, behaviour));
});

const lists = [
  { path: "/workers/scripts", operation: "list Workers scripts" },
  { path: "/hyperdrive/configs", operation: "list Hyperdrive configs" },
  { path: "/storage/kv/namespaces", operation: "list KV namespaces" },
] as const;

const faults: ReadonlyArray<{
  readonly name: string;
  readonly fault: Fault;
  readonly status: number;
  readonly phase: InventoryFailed["phase"];
}> = [
  {
    name: "403",
    fault: { status: 403, body: `{"success":false,"errors":["${bodyCanary}"]}` },
    status: 403,
    phase: "status",
  },
  {
    name: "500",
    fault: { status: 500, body: `{"success":false,"errors":["${bodyCanary}"]}` },
    status: 500,
    phase: "status",
  },
  {
    name: "malformed 200",
    fault: { status: 200, body: `{"success":true,"result":"${bodyCanary}"}` },
    status: 200,
    phase: "decode",
  },
  { name: "unparsable 200", fault: { status: 200, body: `<html>${bodyCanary}</html>` }, status: 200, phase: "body" },
];

const crowded: Account = {
  scripts: [...unrelated.scripts, "pvrotation-auth-g2rot"],
  hyperdrives: [
    ...unrelated.hyperdrives,
    { id: "hd-other", name: "other-app", user: "other" },
    { id: "hd-fixture", name: "pvrotation-authhyperdrive-g2rot", user: "pscale_api_a" },
  ],
  namespaces: [
    ...unrelated.namespaces,
    { id: "kv-a", title: "a" },
    { id: "kv-b", title: "b" },
    { id: "kv-c", title: "c" },
    { id: "kv-fixture", title: "pvrotation-mailrecords-g2rot" },
  ],
};

describe("rotation fixture Cloudflare inventory", () => {
  it.effect("reads an account without fixture resources as empty", () =>
    Effect.gen(function* () {
      const inventory = yield* run(cloudflareInventory, unrelated);

      expect(inventory).toStrictEqual({ scripts: [], hyperdrives: [], namespaces: [] });
    }),
  );

  it.effect("finds fixture resources on every list, including those past the first page", () =>
    Effect.gen(function* () {
      const inventory = yield* run(cloudflareInventory, crowded);

      expect(inventory).toStrictEqual({
        scripts: ["pvrotation-auth-g2rot"],
        hyperdrives: [{ id: "hd-fixture", name: "pvrotation-authhyperdrive-g2rot" }],
        namespaces: [{ id: "kv-fixture", title: "pvrotation-mailrecords-g2rot" }],
      });
    }),
  );

  for (const { path, operation } of lists) {
    for (const { name, fault, status, phase } of faults) {
      it.effect(`fails a ${name} from ${operation} without its body or token`, () =>
        Effect.gen(function* () {
          const failure = yield* run(cloudflareInventory, crowded, new Map([[path, fault]])).pipe(Effect.flip);
          const serialized = yield* encodeJson(failure);

          expect(failure).toStrictEqual(InventoryFailed.make({ operation, status, phase }));
          expect(serialized).not.toContain(bodyCanary);
          expect(serialized).not.toContain(tokenCanary);
        }),
      );
    }
  }

  it.effect("fails a paged list whose pages do not advance", () =>
    Effect.gen(function* () {
      const failure = yield* run(cloudflareInventory, crowded, new Map(), { ignorePage: true }).pipe(Effect.flip);

      expect(failure).toStrictEqual(
        InventoryFailed.make({ operation: "list Hyperdrive configs", status: 200, phase: "pagination" }),
      );
    }),
  );

  it.effect("tells an absent resource from one that is present or could not be read", () =>
    Effect.gen(function* () {
      const seen = yield* run(
        Effect.all(
          {
            deleted: scriptPresence("pvrotation-probe-g2rot"),
            kept: scriptPresence("pvrotation-auth-g2rot"),
            configDeleted: hyperdriveConfig("hd-gone"),
            config: hyperdriveConfig("hd-fixture"),
          },
          { concurrency: 1 },
        ),
        crowded,
      );

      const refused = yield* run(
        scriptPresence("pvrotation-auth-g2rot"),
        crowded,
        new Map([["/workers/scripts/pvrotation-auth-g2rot/settings", { status: 403, body: bodyCanary }]]),
      ).pipe(Effect.flip);

      const malformed = yield* run(
        hyperdriveConfig("hd-fixture"),
        crowded,
        new Map([["/hyperdrive/configs/hd-fixture", { status: 200, body: `{"success":true,"result":{}}` }]]),
      ).pipe(Effect.flip);

      expect(seen).toStrictEqual({
        deleted: "absent",
        kept: "present",
        configDeleted: { status: 404, origin: null },
        config: { status: 200, origin: { user: "pscale_api_a", host: "db.example", port: 5432 } },
      });
      expect(refused).toStrictEqual(
        InventoryFailed.make({ operation: "get Worker script", status: 403, phase: "status" }),
      );
      expect(malformed).toStrictEqual(
        InventoryFailed.make({ operation: "get Hyperdrive config", status: 200, phase: "decode" }),
      );
    }),
  );

  it.effect("reports a namespace that no deploy output named, found on a later page", () =>
    Effect.gen(function* () {
      const remaining = yield* run(
        remainingCloudflare({
          scripts: new Set(["pvrotation-probe-g2rot"]),
          hyperdrives: new Set(["hd-gone"]),
        }),
        { ...unrelated, namespaces: crowded.namespaces },
      );

      expect(remaining.leftover).toStrictEqual(["kv-fixture"]);
      expect(remaining.scripts).toStrictEqual([{ name: "pvrotation-probe-g2rot", seen: "absent" }]);
      expect(remaining.hyperdrives).toStrictEqual([{ id: "hd-gone", seen: "absent" }]);
    }),
  );
});

describe("inventory completeness", () => {
  for (const { path, operation } of lists) {
    it.effect(`${operation} refuses an empty response that advertises unread results`, () =>
      Effect.gen(function* () {
        const body = yield* encodeJson({ success: true, result: [], result_info: { page: 1, total_count: 1 } });

        const failure = yield* run(
          cloudflareInventory,
          { scripts: [], hyperdrives: [], namespaces: [] },
          new Map([[path, { status: 200, body }]]),
        ).pipe(Effect.flip);

        expect(failure).toStrictEqual(InventoryFailed.make({ operation, status: 200, phase: "pagination" }));
      }),
    );
  }
});

const owned = "pvrotation-owned";

const none = { scripts: [], hyperdrives: [], namespaces: [] };

const endpoints = [
  {
    path: "/workers/scripts",
    operation: "list Workers scripts",
    paged: false,
    item: (name: string) => ({ id: name }),
    found: { ...none, scripts: [owned] },
  },
  {
    path: "/hyperdrive/configs",
    operation: "list Hyperdrive configs",
    paged: true,
    item: (name: string) => ({ id: `hd-${name}`, name, origin: { host: "db.example", port: 5432, user: "synthetic" } }),
    found: { ...none, hyperdrives: [{ id: `hd-${owned}`, name: owned }] },
  },
  {
    path: "/storage/kv/namespaces",
    operation: "list KV namespaces",
    paged: true,
    item: (name: string) => ({ id: `kv-${name}`, title: name }),
    found: { ...none, namespaces: [{ id: `kv-${owned}`, title: owned }] },
  },
] as const;

type Served = { readonly items: ReadonlyArray<string>; readonly info: Readonly<Record<string, number>> };

type Protocol = {
  readonly name: string;
  readonly pages: ReadonlyArray<Served>;
  readonly outcome: "pagination" | "decode" | "owned" | "none";
};

const pagedProtocols: ReadonlyArray<Protocol> = [
  {
    name: "duplicate IDs on the first page that satisfy the total",
    pages: [{ items: ["a", "a"], info: { page: 1, per_page: 2, count: 2, total_count: 2 } }],
    outcome: "pagination",
  },
  {
    name: "duplicate IDs within a later page that satisfy the total",
    pages: [
      { items: ["a", "b"], info: { page: 1, per_page: 2, count: 2, total_count: 4 } },
      { items: ["c", "c"], info: { page: 2, per_page: 2, count: 2, total_count: 4 } },
    ],
    outcome: "pagination",
  },
  {
    name: "unique IDs on one page that satisfy the total",
    pages: [{ items: ["a", owned], info: { page: 1, per_page: 2, count: 2, total_count: 2 } }],
    outcome: "owned",
  },
  {
    name: "an empty first page that advertises a second page",
    pages: [{ items: [], info: { page: 1, per_page: 100, count: 0, total_pages: 2 } }],
    outcome: "pagination",
  },
  {
    name: "an empty page whose count reports items",
    pages: [{ items: [], info: { page: 1, count: 2 } }],
    outcome: "pagination",
  },
  {
    name: "a nonempty page whose count disagrees",
    pages: [
      { items: ["a"], info: { page: 1, count: 2 } },
      { items: [], info: { page: 2, count: 0 } },
    ],
    outcome: "pagination",
  },
  {
    name: "a total count that shrinks to the items already read",
    pages: [
      { items: ["a", "b"], info: { page: 1, per_page: 2, count: 2, total_count: 3 } },
      { items: [], info: { page: 2, per_page: 2, count: 0, total_count: 2 } },
    ],
    outcome: "pagination",
  },
  {
    name: "a page size that changes between pages",
    pages: [
      { items: ["a", "b"], info: { page: 1, per_page: 2 } },
      { items: ["c"], info: { page: 2, per_page: 3 } },
      { items: [], info: { page: 3, per_page: 3 } },
    ],
    outcome: "pagination",
  },
  {
    name: "a page count that changes between pages",
    pages: [
      { items: ["a", "b"], info: { page: 1, total_pages: 3 } },
      { items: ["c"], info: { page: 2, total_pages: 2 } },
      { items: [], info: { page: 3, total_pages: 2 } },
    ],
    outcome: "pagination",
  },
  {
    name: "an empty page before the advertised last page",
    pages: [
      { items: ["a", "b"], info: { page: 1, total_pages: 3 } },
      { items: [], info: { page: 2, total_pages: 3 } },
    ],
    outcome: "pagination",
  },
  {
    name: "items on an inventory that reports no pages",
    pages: [
      { items: ["a"], info: { page: 1, total_pages: 0 } },
      { items: [], info: { page: 2, total_pages: 0 } },
    ],
    outcome: "pagination",
  },
  {
    name: "items past the advertised last page",
    pages: [
      { items: ["a"], info: { page: 1, total_pages: 1 } },
      { items: ["b"], info: { page: 2, total_pages: 1 } },
      { items: [], info: { page: 3, total_pages: 1 } },
    ],
    outcome: "pagination",
  },
  {
    name: "a reached total count while more pages are advertised",
    pages: [{ items: ["a"], info: { page: 1, total_count: 1, total_pages: 2 } }],
    outcome: "pagination",
  },
  {
    name: "more items than the reported page size",
    pages: [
      { items: ["a", "b", "c"], info: { page: 1, per_page: 2 } },
      { items: [], info: { page: 2, per_page: 2 } },
    ],
    outcome: "pagination",
  },
  {
    name: "a negative page count",
    pages: [{ items: [], info: { page: 1, total_pages: -1 } }],
    outcome: "decode",
  },
  {
    name: "an empty inventory that reports no pages",
    pages: [{ items: [], info: { page: 1, per_page: 100, count: 0, total_pages: 0 } }],
    outcome: "none",
  },
  {
    name: "an empty inventory reported as one page",
    pages: [{ items: [], info: { page: 1, per_page: 100, count: 0, total_count: 0, total_pages: 1 } }],
    outcome: "none",
  },
  {
    name: "complete totals that end on their last page",
    pages: [
      { items: ["a", owned], info: { page: 1, per_page: 2, count: 2, total_count: 3, total_pages: 2 } },
      { items: ["b"], info: { page: 2, per_page: 2, count: 1, total_count: 3, total_pages: 2 } },
    ],
    outcome: "owned",
  },
  {
    name: "pages without totals read to the empty page",
    pages: [
      { items: ["a", "b"], info: { page: 1, per_page: 2, count: 2 } },
      { items: [owned], info: { page: 2, per_page: 2, count: 1 } },
      { items: [], info: { page: 3, per_page: 2, count: 0 } },
    ],
    outcome: "owned",
  },
  {
    name: "a page count read to the empty page after it",
    pages: [
      { items: ["a", "b"], info: { page: 1, per_page: 2, total_pages: 2 } },
      { items: [owned], info: { page: 2, per_page: 2, total_pages: 2 } },
      { items: [], info: { page: 3, per_page: 2, total_pages: 2 } },
    ],
    outcome: "owned",
  },
];

const singleProtocols: ReadonlyArray<Protocol> = [
  {
    name: "duplicate IDs that satisfy the single response total",
    pages: [{ items: ["a", "a"], info: { page: 1, per_page: 2, count: 2, total_count: 2, total_pages: 1 } }],
    outcome: "pagination",
  },
  {
    name: "an empty list that advertises a second page",
    pages: [{ items: [], info: { page: 1, per_page: 100, count: 0, total_pages: 2 } }],
    outcome: "pagination",
  },
  {
    name: "an empty list whose count reports items",
    pages: [{ items: [], info: { count: 1 } }],
    outcome: "pagination",
  },
  {
    name: "items on a list that reports no pages",
    pages: [{ items: ["a"], info: { total_pages: 0 } }],
    outcome: "pagination",
  },
  { name: "a list served as another page", pages: [{ items: ["a"], info: { page: 2 } }], outcome: "pagination" },
  {
    name: "a complete list on its one page",
    pages: [{ items: [owned, "a"], info: { page: 1, per_page: 100, count: 2, total_count: 2, total_pages: 1 } }],
    outcome: "owned",
  },
  {
    name: "an empty list that reports no pages",
    pages: [{ items: [], info: { page: 1, per_page: 100, count: 0, total_count: 0, total_pages: 0 } }],
    outcome: "none",
  },
];

describe("inventory page metadata", () => {
  for (const { path, operation, paged, item, found } of endpoints) {
    for (const { name, pages, outcome } of paged ? pagedProtocols : singleProtocols) {
      it.effect(`${operation} on ${name}`, () =>
        Effect.gen(function* () {
          const servedPages = yield* Effect.forEach(
            pages,
            ({ items, info }, index) =>
              encodeJson({
                success: true,
                messages: [bodyCanary],
                result: Array.map(items, item),
                result_info: info,
              }).pipe(
                Effect.map((body): [string, Fault] => [
                  paged ? `${path}?page=${index + 1}&per_page=100` : path,
                  { status: 200, body },
                ]),
              ),
            { concurrency: 1 },
          );

          const served = new Map(servedPages);
          const read = yield* run(cloudflareInventory, none, served).pipe(Effect.result);
          const serialized = yield* encodeJson(read);

          const expected = {
            owned: Result.succeed(found),
            none: Result.succeed(none),
            pagination: Result.fail(InventoryFailed.make({ operation, status: 200, phase: "pagination" })),
            decode: Result.fail(InventoryFailed.make({ operation, status: 200, phase: "decode" })),
          };

          expect(read).toStrictEqual(expected[outcome]);
          expect(serialized).not.toContain(bodyCanary);
          expect(serialized).not.toContain(tokenCanary);
        }),
      );
    }
  }
});

const settingsPath = "/workers/scripts/pvserving-apiworker-g2serve/settings";

const readBindings = Effect.fnUntraced(function* (bindings: ReadonlyArray<Schema.Json>) {
  const body = yield* encodeJson({ success: true, result: { bindings } });

  return yield* run(
    workerBindings("pvserving-apiworker-g2serve"),
    none,
    new Map([[settingsPath, { status: 200, body }]]),
  ).pipe(Effect.result);
});

const authService = { type: "service", name: "AUTH", service: "pvserving-authworker-g2serve" };

describe("Worker binding settings", () => {
  for (const [name, binding] of [
    ["a service binding without its service", { type: "service", name: "ONBOARDING" }],
    ["a service binding with an empty service", { type: "service", name: "ONBOARDING", service: "" }],
    ["a service binding whose service is not a string", { type: "service", name: "ONBOARDING", service: 7 }],
    ["a Hyperdrive binding without its id", { type: "hyperdrive", name: "DB" }],
    ["a Hyperdrive binding with an empty id", { type: "hyperdrive", name: "DB", id: "" }],
    ["a Hyperdrive binding whose id is null", { type: "hyperdrive", name: "DB", id: null }],
  ] as const) {
    it.effect(`refuses ${name} instead of reading it as no target`, () =>
      Effect.gen(function* () {
        const read = yield* readBindings([authService, binding]);

        expect(read).toStrictEqual(
          Result.fail(InventoryFailed.make({ operation: "get Worker settings", status: 200, phase: "decode" })),
        );
      }),
    );
  }

  it.effect("reads service and Hyperdrive targets and keeps only the type and name of other bindings", () =>
    Effect.gen(function* () {
      const read = yield* readBindings([
        authService,
        { type: "hyperdrive", name: "DB", id: "hd-serving" },
        { type: "secret_text", name: "ACCOUNT_WRITE_KEY", text: bodyCanary },
        { type: "plain_text", name: "PUBLIC_APP_URL", text: `https://${bodyCanary}.example` },
        { type: "kv_namespace", name: "MAIL_RECORDS", namespace_id: "kv-serving" },
      ]);

      const serialized = yield* encodeJson(read);

      expect(read).toStrictEqual(
        Result.succeed({
          services: [{ name: "AUTH", service: "pvserving-authworker-g2serve" }],
          hyperdrives: [{ name: "DB", id: "hd-serving" }],
          others: [
            { type: "secret_text", name: "ACCOUNT_WRITE_KEY" },
            { type: "plain_text", name: "PUBLIC_APP_URL" },
            { type: "kv_namespace", name: "MAIL_RECORDS" },
          ],
        }),
      );
      expect(serialized).not.toContain(bodyCanary);
    }),
  );
});
