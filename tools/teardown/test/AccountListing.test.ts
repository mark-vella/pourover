import * as Nuke from "alchemy/Nuke";
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { Credentials as PlanetscaleCredentials } from "@distilled.cloud/planetscale/Credentials";
import { describe, expect, it } from "@effect/vitest";

import * as AccountListing from "../src/AccountListing.ts";

describe("toCloudObject", () => {
  // Each attribute record has the keys its provider's `list` returns, cited in `src/AccountListing.ts`, and the key is
  // the one its provider's `delete` acts on (`deleteKeys`).
  it.each([
    ["Cloudflare.Worker", { accountId: "a", workerId: "w", workerName: "worker-name" }, "worker-name", "worker-name"],
    ["Cloudflare.Hyperdrive", { hyperdriveId: "h", name: "hyperdrive-name", accountId: "a" }, "hyperdrive-name", "h"],
    ["Cloudflare.KV.Namespace", { title: "Kv-Title", namespaceId: "n" }, "Kv-Title", "n"],
    ["Cloudflare.R2.Bucket", { bucketName: "bucket-name", jurisdiction: "default" }, "bucket-name", "bucket-name"],
    ["Cloudflare.Access.Application", { applicationId: "app", aud: "aud", name: "App-Name" }, "App-Name", "app"],
    [
      "Planetscale.PostgresDatabase",
      { id: "d", name: "database-name", organization: "o", deletionProtection: true },
      "database-name",
      "database-name",
    ],
    [
      "Planetscale.PostgresBranch",
      { id: "b", name: "branch-name", database: "database-name" },
      "branch-name",
      "branch-name",
    ],
    [
      "Planetscale.PostgresRole",
      { id: "r", name: "role-name", database: "database-name", branch: "main" },
      "role-name",
      "r",
    ],
  ] as const)("reads the name and delete key of a listed %s", (type, attributes, name, key) => {
    const maybeProtection =
      type === "Planetscale.PostgresDatabase" ? Option.some({ on: true, organization: "o" }) : Option.none();

    expect(AccountListing.toCloudObject({ type, attributes })).toStrictEqual(
      Result.succeed({
        type,
        name,
        host: Option.none(),
        zone: Option.none(),
        key: Option.some(key),
        protection: maybeProtection,
      }),
    );
  });

  // A type deleted by an id, listed without it: the destroy would find no object under a row's id and pass the row.
  it.each([
    ["Cloudflare.Hyperdrive", { name: "hyperdrive-name", accountId: "a" }, "hyperdriveId"],
    ["Cloudflare.KV.Namespace", { title: "acme-sessions" }, "namespaceId"],
    ["Cloudflare.Access.Application", { aud: "aud", name: "App-Name" }, "applicationId"],
    ["Planetscale.PostgresRole", { name: "role-name", database: "database-name", branch: "main" }, "id"],
    ["Cloudflare.Email.SendingSubdomain", { zoneId: "zone-1", name: "mail.example.com" }, "subdomainId"],
  ] as const)("fails a listed %s without the id its delete acts on", (type, attributes, field) => {
    const read = AccountListing.toCloudObject({ type, attributes });

    expect(Result.isFailure(read)).toBe(true);
    expect(Result.isFailure(read) ? read.failure : undefined).toStrictEqual({
      source: type,
      message: expect.stringContaining(`a listed object without ${field}, the key its delete acts on`),
    });
  });

  it("reads a database's deletion flag, and fails one listed without it", () => {
    const off = AccountListing.toCloudObject({
      type: "Planetscale.PostgresDatabase",
      attributes: { name: "database-name", organization: "o", deletionProtection: false },
    });

    const unread = AccountListing.toCloudObject({
      type: "Planetscale.PostgresDatabase",
      attributes: { name: "database-name", organization: "o" },
    });

    expect(Result.map(off, (object) => object.protection)).toStrictEqual(
      Result.succeed(Option.some({ on: false, organization: "o" })),
    );
    expect(Result.isFailure(unread)).toBe(true);
  });

  it("reads a Workflow with the script that hosts it", () => {
    const read = AccountListing.toCloudObject({
      type: "Cloudflare.Workflow",
      attributes: { workflowId: "wf", workflowName: "s-onboarding-1a2b3c4d", scriptName: "s", className: "C" },
    });

    expect(read).toStrictEqual(
      Result.succeed({
        type: "Cloudflare.Workflow",
        name: "s-onboarding-1a2b3c4d",
        host: Option.some("s"),
        zone: Option.none(),
        key: Option.some("s-onboarding-1a2b3c4d"),
        protection: Option.none(),
      }),
    );
  });

  it("reads a sending subdomain with the zone it is on", () => {
    // The keys of `toAttributes`, `@alchemy.run/cloudflare/src/Email/SendingSubdomain.ts:315-328`.
    const read = AccountListing.toCloudObject({
      type: "Cloudflare.Email.SendingSubdomain",
      attributes: { subdomainId: "s", zoneId: "zone-1", name: "mail.example.com", enabled: true },
    });

    expect(read).toStrictEqual(
      Result.succeed({
        type: "Cloudflare.Email.SendingSubdomain",
        name: "mail.example.com",
        host: Option.none(),
        zone: Option.some("zone-1"),
        key: Option.some("s"),
        protection: Option.none(),
      }),
    );
  });

  it("fails, rather than drops, an answer in a shape it cannot read", () => {
    const read = AccountListing.toCloudObject({ type: "Cloudflare.Worker", attributes: { workerId: "w" } });

    expect(Result.isFailure(read)).toBe(true);
  });
});

describe("toNamespace", () => {
  it("takes the host from the script, and from the name when Cloudflare leaves the script out", () => {
    const maybeScripted = AccountListing.toNamespace({ name: "w_Counter", script: "w" });

    const maybeUnscripted = AccountListing.toNamespace({
      name: "pvplacement-e2placement-euprobe-x_CounterAggregate",
      script: null,
    });

    expect([maybeScripted, maybeUnscripted]).toStrictEqual([
      Option.some({
        type: "Cloudflare.DurableObjectNamespace",
        name: "w_Counter",
        host: Option.some("w"),
        zone: Option.none(),
        key: Option.none(),
        protection: Option.none(),
      }),
      Option.some({
        type: "Cloudflare.DurableObjectNamespace",
        name: "pvplacement-e2placement-euprobe-x_CounterAggregate",
        host: Option.some("pvplacement-e2placement-euprobe-x"),
        zone: Option.none(),
        key: Option.none(),
        protection: Option.none(),
      }),
    ]);
  });
});

describe("checkedScan", () => {
  const requested = ["Cloudflare.Worker", "Planetscale.PostgresRole"];

  it.effect("fails as incomplete when no provider is registered for a requested type, which Alchemy's scan skips", () =>
    Effect.gen(function* () {
      // Alchemy's own list over a context with no providers answers no resources and no failures.
      const failure = yield* AccountListing.checkedScan({
        requested,
        scan: Nuke.list({ context: Context.empty(), mode: "live", include: requested }),
      }).pipe(Effect.flip);

      expect(failure).toStrictEqual(
        AccountListing.CensusIncomplete.make({
          failures: [
            { source: "Cloudflare.Worker", message: "no provider for this type answered the scan" },
            { source: "Planetscale.PostgresRole", message: "no provider for this type answered the scan" },
          ],
        }),
      );
    }),
  );

  it("reads the objects when every requested type was asked", () => {
    const read = AccountListing.readScan({
      requested,
      asked: requested,
      resources: [{ providerId: "Cloudflare.Worker", attributes: { workerName: "worker-name" } }],
      failures: [],
    });

    expect(read).toStrictEqual(
      Result.succeed([
        {
          type: "Cloudflare.Worker",
          name: "worker-name",
          host: Option.none(),
          zone: Option.none(),
          key: Option.some("worker-name"),
          protection: Option.none(),
        },
      ]),
    );
  });

  it.effect("asks for a sending subdomain, which a stack declares and no generated name names", () =>
    Effect.gen(function* () {
      // Alchemy's own list over a context like `Cloudflare.providers()`: every scanned type answers empty but the
      // sending subdomains, whose list holds one.
      const provider = (listed: ReadonlyArray<Record<string, string>>) => ({
        reconcile: () => Effect.void,
        delete: () => Effect.void,
        list: () => Effect.succeed(listed),
      });

      const context = Context.makeUnsafe(
        new Map([
          ...Array.map(AccountListing.scannedTypes, (type) => [type, provider([])] as const),
          [
            "Cloudflare.Email.SendingSubdomain",
            provider([{ subdomainId: "s", zoneId: "zone-1", name: "mail.example.com" }]),
          ] as const,
        ]),
      );

      const result = yield* AccountListing.checkedScan({
        requested: AccountListing.scannedTypes,
        scan: Nuke.list({ context, mode: "live", include: AccountListing.scannedTypes }),
      });

      expect(result.objects).toStrictEqual([
        {
          type: "Cloudflare.Email.SendingSubdomain",
          name: "mail.example.com",
          host: Option.none(),
          zone: Option.some("zone-1"),
          key: Option.some("s"),
          protection: Option.none(),
        },
      ]);
    }),
  );
});

/** A scan context that holds Cloudflare's login as the providers resolve it, for account `cloudflare-account`. */
const cloudflareLogin = Context.make(
  Cloudflare.CloudflareEnvironment,
  Effect.succeed({
    type: "apiToken" as const,
    apiToken: Redacted.make("fake-token"),
    accountId: "cloudflare-account",
    source: { type: "env" as const },
  }),
).pipe(
  Context.add(
    Cloudflare.Credentials,
    Effect.succeed({
      type: "apiToken" as const,
      apiToken: Redacted.make("fake-token"),
      apiBaseUrl: "https://api.cloudflare.test/client/v4",
    }),
  ),
);

describe("listNamespaces", () => {
  it.effect("lists the namespaces of the account the scan's Cloudflare login reaches, and returns that account", () =>
    Effect.gen(function* () {
      const requested = yield* Ref.make<ReadonlyArray<string>>([]);

      const body = yield* Function.pipe(
        {
          success: true,
          errors: [],
          messages: [],
          result: [{ id: "n", name: "w_Counter", script: "w" }],
          result_info: { page: 1, per_page: 20, count: 1, total_count: 1, total_pages: 1 },
        },
        Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown)),
      );

      const client = HttpClient.make((request) =>
        Effect.as(
          Ref.update(requested, (urls) => [...urls, request.url]),
          HttpClientResponse.fromWeb(
            request,
            new Response(body, { status: 200, headers: { "content-type": "application/json" } }),
          ),
        ),
      );

      const listed = yield* AccountListing.listNamespaces({ context: cloudflareLogin }).pipe(
        Effect.provideService(HttpClient.HttpClient, client),
      );

      expect(listed).toStrictEqual({
        namespaces: [
          {
            type: "Cloudflare.DurableObjectNamespace",
            name: "w_Counter",
            host: Option.some("w"),
            zone: Option.none(),
            key: Option.none(),
            protection: Option.none(),
          },
        ],
        accountId: "cloudflare-account",
      });

      const urls = yield* Ref.get(requested);

      expect(urls).toStrictEqual([
        "https://api.cloudflare.test/client/v4/accounts/cloudflare-account/workers/durable_objects/namespaces?page=1&per_page=1000",
      ]);
    }),
  );

  it.effect("names the login service a scan's context lacks", () =>
    Effect.gen(function* () {
      // The list call is never reached, so its HTTP client answers nothing.
      const unused = HttpClient.make(() => Effect.die("the namespace list was called"));

      const failure = yield* AccountListing.listNamespaces({ context: Context.empty() }).pipe(
        Effect.provideService(HttpClient.HttpClient, unused),
        Effect.flip,
      );

      expect(failure).toStrictEqual(
        AccountListing.CensusIncomplete.make({
          failures: [
            {
              source: "Cloudflare.DurableObjectNamespace",
              message: "the scan's context has no Cloudflare.CloudflareEnvironment",
            },
          ],
        }),
      );
    }),
  );
});

describe("planetscaleOrganization", () => {
  it.effect("reads the organization of the scan's PlanetScale login", () =>
    Effect.gen(function* () {
      const context = Context.make(
        PlanetscaleCredentials,
        Effect.succeed({
          type: "oauth" as const,
          accessToken: Redacted.make("fake-token"),
          organization: "acme",
          apiBaseUrl: "https://api.planetscale.test/v1",
        }),
      );

      const organization = yield* AccountListing.planetscaleOrganization({ context });

      expect(organization).toBe("acme");
    }),
  );

  it.effect("names the PlanetScale login a scan's context lacks", () =>
    Effect.gen(function* () {
      const failure = yield* AccountListing.planetscaleOrganization({ context: Context.empty() }).pipe(Effect.flip);

      expect(failure).toStrictEqual(
        AccountListing.CensusIncomplete.make({
          failures: [{ source: "Planetscale", message: "the scan's context has no PlanetScale Credentials" }],
        }),
      );
    }),
  );
});
