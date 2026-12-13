import * as Alchemist from "alchemy/Alchemist";
import * as Events from "alchemy/Events";
import type * as Nuke from "alchemy/Nuke";
import type { ConfiguredStack } from "alchemy/Stack";
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Formatter from "effect/Formatter";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as durableObjectsApi from "@distilled.cloud/cloudflare/durable-objects";
import { Credentials as PlanetscaleCredentials } from "@distilled.cloud/planetscale/Credentials";

import * as OwnedName from "./OwnedName.ts";

/** A PlanetScale database's deletion protection, as its provider's `list` reads it, and the organization it is in. */
type DatabaseGuardState = { readonly on: boolean; readonly organization: string };

/**
 * One object returned by a provider's list call.
 *
 * A hosted object also names the Worker script that hosts it in `host`, and a sending subdomain the zone it is on in
 * `zone`; both are `None` for every other type. `key` is what the type's provider deletes it by ({@link deleteKeyOf}),
 * `None` only for a Durable Object namespace, which is deleted with its Worker. `protection` is a PlanetScale
 * database's deletion flag, `None` for every other type.
 */
export type CloudObject = {
  readonly type: OwnedName.CloudType;
  readonly name: string;
  readonly host: Option.Option<string>;
  readonly zone: Option.Option<string>;
  readonly key: Option.Option<string>;
  readonly protection: Option.Option<DatabaseGuardState>;
};

type ListFailure = { readonly source: string; readonly message: string };

const ListFailure = Schema.Struct({ source: Schema.String, message: Schema.String });

/** A list call failed or answered in a shape the census cannot read, so an empty answer proves nothing. */
export class CensusIncomplete extends Schema.TaggedError<CensusIncomplete, { readonly brand: unique symbol }>()(
  "CensusIncomplete",
  { failures: Schema.Array(ListFailure) },
) {}

const incomplete = (input: { readonly source: string; readonly cause: unknown }) =>
  CensusIncomplete.make({ failures: [{ source: input.source, message: Formatter.format(input.cause) }] });

/**
 * The attribute each provider's `list` puts the cloud name in.
 *
 * `workerName` (`Workers/WorkerProvider.ts:4703-4708`), `name` for Hyperdrive (`Hyperdrive/Connection.ts:592-594`),
 * `title` for KV (`KV/Namespace.ts:236-238`), `bucketName` for R2 (`R2/Bucket.ts:1056`), `name` for Access
 * (`Access/Application.ts:1049`), and `name` for PlanetScale databases, branches and roles
 * (`Postgres/PostgresDatabase.ts:476`, `Branch.ts:237`, `Postgres/PostgresRole.ts:513`). A Workflow names its host in
 * `scriptName` (`Workflows/Workflow.ts:1293-1310`).
 */
const listedName = {
  "Cloudflare.Worker": "workerName",
  "Cloudflare.Hyperdrive": "name",
  "Cloudflare.KV.Namespace": "title",
  "Cloudflare.R2.Bucket": "bucketName",
  "Cloudflare.Access.Application": "name",
  "Planetscale.PostgresDatabase": "name",
  "Planetscale.PostgresBranch": "name",
  "Planetscale.PostgresRole": "name",
} satisfies globalThis.Record<OwnedName.NamedType, string>;

/**
 * The attribute each provider's `delete` acts on, which its `list` and its state row both hold.
 *
 * The Worker's `workerName` (`Workers/WorkerProvider.ts:5605-5716`), Hyperdrive's `hyperdriveId`
 * (`Hyperdrive/Connection.ts:482-489`), KV's `namespaceId` (`KV/Namespace.ts:220-227`), R2's `bucketName`
 * (`R2/Bucket.ts:1533-1546`), Access's `applicationId` (`Access/Application.ts:894-901`), a PlanetScale database's and
 * branch's `name` (`Postgres/PostgresDatabase.ts:444-446`, `Branch.ts:671-681`), a role's `id`
 * (`Postgres/PostgresRole.ts:356-364`), a Workflow's `workflowName` (`Workflows/Workflow.ts:1454-1461`) and a sending
 * subdomain's `subdomainId` (`Email/SendingSubdomain.ts:275-284`).
 */
const deleteKeys = {
  "Cloudflare.Worker": "workerName",
  "Cloudflare.Hyperdrive": "hyperdriveId",
  "Cloudflare.KV.Namespace": "namespaceId",
  "Cloudflare.R2.Bucket": "bucketName",
  "Cloudflare.Access.Application": "applicationId",
  "Planetscale.PostgresDatabase": "name",
  "Planetscale.PostgresBranch": "name",
  "Planetscale.PostgresRole": "id",
  "Cloudflare.Workflow": "workflowName",
  "Cloudflare.Email.SendingSubdomain": "subdomainId",
} satisfies globalThis.Record<Exclude<OwnedName.CloudType, "Cloudflare.DurableObjectNamespace">, string>;

const keyFields: Readonly<globalThis.Record<string, string>> = deleteKeys;

/** The key a provider deletes an object of `type` by, from its attributes or state row, if they hold it. */
export const deleteKeyOf = (input: { readonly type: string; readonly attributes: Attributes }) =>
  Option.flatMap(Record.get(keyFields, input.type), (field) => textOf(input.attributes, field));

type Attributes = Readonly<globalThis.Record<string, unknown>>;

type KeylessCloudObject = {
  readonly type: OwnedName.CloudType;
  readonly name: string;
  readonly host: Option.Option<string>;
  readonly zone: Option.Option<string>;
  readonly protection: Option.Option<DatabaseGuardState>;
};

const unreadable = (type: string, attributes: Attributes): ListFailure => ({
  source: type,
  message: `a listed object the census cannot read: ${Formatter.format(attributes)}`,
});

const keyless = (type: string, attributes: Attributes): ListFailure => ({
  source: type,
  message: `a listed object without ${Option.getOrElse(Record.get(keyFields, type), () => "the key")}, the key its delete acts on, so whether a state row names it cannot be read: ${Formatter.format(attributes)}`,
});

/**
 * Attaches the key a provider deletes an object by.
 *
 * An object of a type deleted by a key, listed without it, fails the census: the destroy reads a row's object by that
 * key (`Ownership.ts`), so an object it cannot find there would pass unchecked.
 */
const withKey = (object: KeylessCloudObject, attributes: Attributes): Result.Result<CloudObject, ListFailure> =>
  Option.match(deleteKeyOf({ type: object.type, attributes }), {
    onNone: () => Result.fail(keyless(object.type, attributes)),
    onSome: (key) => Result.succeed({ ...object, key: Option.some(key) }),
  });

/** A database's deletion flag, which the census reports; one listed without it fails the census. */
const guardOf = (
  type: OwnedName.NamedType,
  attributes: Attributes,
): Result.Result<Option.Option<DatabaseGuardState>, ListFailure> =>
  type === "Planetscale.PostgresDatabase"
    ? Option.match(
        // `deletionProtection` and `organization` in `@alchemy.run/planetscale/src/Postgres/PostgresDatabase.ts:477-494`.
        Function.pipe(
          attributes,
          Schema.decodeUnknownOption(
            Schema.Struct({ deletionProtection: Schema.Boolean, organization: Schema.NonEmptyString }),
          ),
        ),
        {
          onNone: () => Result.fail(unreadable(type, attributes)),
          onSome: (fields) =>
            Result.succeed(Option.some({ on: fields.deletionProtection, organization: fields.organization })),
        },
      )
    : Result.succeed(Option.none());

/** One attribute of a row or a listed object, when it is a non-empty string. */
export const textOf = (attributes: Attributes, key: string) =>
  Function.pipe(Record.get(attributes, key), Option.filter(Predicate.isString), Option.filter(String.isNonEmpty));

/**
 * Reads one scanned object into a {@link CloudObject}.
 *
 * A Pourover type whose answer has no name, no key its delete acts on, or, for a database, no deletion flag, fails the
 * census rather than drop the object, as maple's sweep fails "rather than green-no-op'ing the safety net".
 */
export const toCloudObject = (input: {
  readonly type: string;
  readonly attributes: Attributes;
}): Result.Result<CloudObject, ListFailure> => {
  if (input.type === "Cloudflare.Workflow") {
    return Option.match(
      Function.pipe(
        input.attributes,
        Schema.decodeUnknownOption(Schema.Struct({ workflowName: Schema.String, scriptName: Schema.String })),
      ),
      {
        onNone: () => Result.fail(unreadable(input.type, input.attributes)),
        onSome: (workflow) =>
          Result.succeed({
            type: "Cloudflare.Workflow",
            name: workflow.workflowName,
            host: workflow.scriptName === "" ? Option.none() : Option.some(workflow.scriptName),
            zone: Option.none(),
            key: Option.some(workflow.workflowName),
            protection: Option.none(),
          }),
      },
    );
  }

  if (input.type === "Cloudflare.Email.SendingSubdomain") {
    return Option.match(
      // `toAttributes` in `@alchemy.run/cloudflare/src/Email/SendingSubdomain.ts:315-328`.
      Function.pipe(
        input.attributes,
        Schema.decodeUnknownOption(Schema.Struct({ name: Schema.NonEmptyString, zoneId: Schema.NonEmptyString })),
      ),
      {
        onNone: () => Result.fail(unreadable(input.type, input.attributes)),
        onSome: (subdomain) =>
          withKey(
            {
              type: "Cloudflare.Email.SendingSubdomain",
              name: subdomain.name,
              host: Option.none(),
              zone: Option.some(subdomain.zoneId),
              protection: Option.none(),
            },
            input.attributes,
          ),
      },
    );
  }

  const maybeNamed = Array.findFirst(OwnedName.namedTypes, (candidate) => candidate === input.type);

  return Option.match(maybeNamed, {
    onNone: () => Result.fail({ source: input.type, message: "a type the census does not read" }),
    onSome: (namedType) =>
      Option.match(textOf(input.attributes, listedName[namedType]), {
        onNone: () => Result.fail(unreadable(input.type, input.attributes)),
        onSome: (name) =>
          Result.flatMap(guardOf(namedType, input.attributes), (protection) =>
            withKey({ type: namedType, name, host: Option.none(), zone: Option.none(), protection }, input.attributes),
          ),
      }),
  });
};

/**
 * Reads a Durable Object namespace into a {@link CloudObject}.
 *
 * A Durable Object namespace is named `<script>_<class>`, and Cloudflare can answer without its `script`
 * (`test/node/domain-placement-baseline.test.ts` in `apps/infra` holds one), so the name stands in for the host.
 */
export const toNamespace = (input: {
  readonly name: string | null | undefined;
  readonly script: string | null | undefined;
}): Option.Option<CloudObject> =>
  Option.map(Option.fromNullishOr(input.name), (named) => ({
    type: "Cloudflare.DurableObjectNamespace",
    name: named,
    host: Option.orElse(Option.fromNullishOr(input.script), () =>
      Option.map(String.lastIndexOf(named, "_"), (cut) => String.slice(named, 0, cut)),
    ),
    zone: Option.none(),
    key: Option.none(),
    protection: Option.none(),
  }));

/** The types the scan asks for: every generated-name type, Workflows, and the types only a state row attributes. */
export const scannedTypes: ReadonlyArray<string> = [
  ...OwnedName.namedTypes,
  "Cloudflare.Workflow",
  ...OwnedName.rowTypes,
];

/**
 * Every resource type the census lists in the account.
 *
 * Includes the scanned ones and the Durable Object namespaces it lists itself. `test/node/owned-names.test.ts` in
 * `apps/infra` fails when a stack declares a type outside this list that it does not name as leaving nothing in the
 * account.
 */
export const listedTypes: ReadonlyArray<string> = Array.dedupe([...scannedTypes, ...OwnedName.hostedTypes]);

/**
 * Runs a provider scan and records which providers it asked.
 *
 * Alchemy's scan skips a requested type with no registered provider without a word (`discover`,
 * `alchemy/src/Nuke.ts:120-144`), so its failures alone cannot show that every type was listed. Each provider it asks
 * emits `nuke.scan.provider.started` (`Nuke.ts:203`), observed here with `Events.onEvent`.
 */
const askingEach = Effect.fnUntraced(function* <A, E, R>(scan: Effect.Effect<A, E, R>) {
  const asked = yield* Ref.make<ReadonlyArray<string>>([]);

  const result = yield* scan.pipe(
    Events.onEvent((event) =>
      event.type === "nuke.scan.provider.started" ? Ref.update(asked, Array.append(event.provider)) : Effect.void,
    ),
  );

  return yield* Ref.get(asked).pipe(Effect.map((providers) => ({ result, asked: providers })));
});

/**
 * Reads a scan into cloud objects.
 *
 * Fails when a requested type was never asked, when a provider's list failed, and when an answer cannot be read, so an
 * empty answer is clean only when every type answered empty.
 */
export const readScan = (input: {
  readonly requested: ReadonlyArray<string>;
  readonly asked: ReadonlyArray<string>;
  readonly resources: ReadonlyArray<Pick<Nuke.Target, "providerId" | "attributes">>;
  readonly failures: ReadonlyArray<Nuke.ProviderFailure>;
}): Result.Result<ReadonlyArray<CloudObject>, CensusIncomplete> => {
  const read = Array.map(input.resources, (resource) =>
    toCloudObject({ type: resource.providerId, attributes: resource.attributes }),
  );

  const unasked = Function.pipe(
    input.requested,
    Array.filter((type) => !Array.contains(input.asked, type)),
    Array.map((type): ListFailure => ({ source: type, message: "no provider for this type answered the scan" })),
  );

  const all = [
    ...unasked,
    ...Array.map(input.failures, (failure) => ({ source: failure.provider, message: failure.message })),
    ...Array.getFailures(read),
  ];

  return Array.isReadonlyArrayNonEmpty(all)
    ? Result.fail(CensusIncomplete.make({ failures: all }))
    : Result.succeed(Array.getSuccesses(read));
};

/**
 * Runs a scan of the requested types and reads it with {@link readScan}.
 *
 * Keeps the scan's own answer for its context. The census runs `Alchemist.Nuke.scan` through it; a test runs
 * `Nuke.list` over a context it built.
 */
export const checkedScan = Effect.fnUntraced(function* <
  A extends Pick<Alchemist.Nuke.NukeScan, "resources" | "failures">,
  E,
  R,
>(input: { readonly requested: ReadonlyArray<string>; readonly scan: Effect.Effect<A, E, R> }) {
  const { result, asked } = yield* askingEach(input.scan);
  const objects = yield* Effect.fromResult(readScan({ requested: input.requested, asked, ...result }));

  return { objects, scan: result };
});

/** The service a scan needs from its context, named when it is missing. */
const fromScanContext = <I, S>(input: {
  readonly context: Context.Context<never>;
  readonly key: Context.Key<I, S>;
  readonly name: string;
  readonly source: string;
}) =>
  Effect.fromOption(Context.getOption(input.context, input.key)).pipe(
    Effect.mapError(() =>
      CensusIncomplete.make({
        failures: [{ source: input.source, message: `the scan's context has no ${input.name}` }],
      }),
    ),
  );

/**
 * Reads the PlanetScale organization the scan's PlanetScale login reaches.
 *
 * Uses the `Credentials` its providers resolved, which their `list` reads too
 * (`@alchemy.run/planetscale/src/Postgres/PostgresDatabase.ts:449`).
 */
export const planetscaleOrganization = Effect.fnUntraced(function* (input: {
  readonly context: Context.Context<never>;
}) {
  const source = "Planetscale";

  const credentials = yield* fromScanContext({
    context: input.context,
    key: PlanetscaleCredentials,
    name: "PlanetScale Credentials",
    source,
  });

  return yield* credentials.pipe(
    Effect.mapBoth({
      onSuccess: (resolved) => resolved.organization,
      onFailure: (cause) => incomplete({ source, cause }),
    }),
    Effect.provideContext(input.context),
  );
});

/**
 * Lists the Durable Object namespaces of the account a scan logged in to, and returns that account's id.
 *
 * The scan's context holds the Cloudflare login its providers resolved, untyped and `@internal`
 * (`alchemy/src/Alchemist/Nuke.ts:34-37`), so the two services the list call needs are read from it by key, and a
 * missing one is named.
 */
export const listNamespaces = Effect.fnUntraced(function* (input: { readonly context: Context.Context<never> }) {
  const source = "Cloudflare.DurableObjectNamespace";

  const resolveEnvironment = yield* fromScanContext({
    context: input.context,
    key: Cloudflare.CloudflareEnvironment,
    name: "Cloudflare.CloudflareEnvironment",
    source,
  });

  const credentials = yield* fromScanContext({
    context: input.context,
    key: Cloudflare.Credentials,
    name: "Cloudflare.Credentials",
    source,
  });

  const environment = yield* resolveEnvironment.pipe(
    Effect.mapError((cause) => incomplete({ source, cause })),
    Effect.provideContext(input.context),
  );

  // One large page, as the Worker provider asks since beta.87: Cloudflare returns the listing's pages in an unstable
  // order, so a walk of 20-row pages can return some rows twice and skip others (alchemy-run/alchemy#3300).
  const listed = yield* durableObjectsApi.listNamespaces
    .items({ accountId: environment.accountId, perPage: 1000 })
    .pipe(
      Stream.runCollect,
      Effect.provideService(Cloudflare.Credentials, credentials),
      Effect.mapError((cause) => incomplete({ source: "Cloudflare.DurableObjectNamespace", cause })),
      Effect.provideContext(input.context),
    );

  const namespaces = Function.pipe(
    Array.fromIterable(listed),
    Array.map((namespace) => toNamespace({ name: namespace.name ?? namespace.id, script: namespace.script })),
    Array.getSomes,
  );

  return { namespaces, accountId: environment.accountId };
});

/**
 * Accounts reached by the listing's Cloudflare and PlanetScale logins.
 *
 * A provider's delete acts in the account its state row names (`output.accountId`, `output.organization`), so the
 * destroy refuses a row that names another (`Ownership.ts`).
 */
export type Logins = { readonly cloudflareAccount: string; readonly planetscaleOrganization: string };

/** Everything the account's providers list, in the shape the census reads, and the accounts the list reached. */
type AccountView = { readonly objects: ReadonlyArray<CloudObject>; readonly logins: Logins };

type ScanOptions = {
  readonly stack: ConfiguredStack<unknown, unknown>;
  readonly profile: Option.Option<string>;
};

/** Service interface for listing objects across Cloudflare and PlanetScale accounts. */
export type AccountListingService = {
  readonly list: Effect.Effect<AccountView, CensusIncomplete>;
};

/** Service that lists deployed cloud objects and login scopes for a teardown census. */
export class AccountListing extends Context.Service<AccountListing, AccountListingService>()(
  "@pourover/teardown/AccountListing",
  {
    /**
     * Builds the read-only account listing over a stack's providers.
     *
     * Runs Alchemy's own read-only scan (`alchemy/src/Alchemist/Nuke.ts:40-58`), limited to the types the census reads,
     * plus the Durable Object namespaces no provider lists, read as the Worker provider reads them
     * (`@alchemy.run/cloudflare/src/Workers/WorkerProvider.ts:5842-5861`). Every call here is a list or a read; none
     * creates, changes or deletes anything in the account. An expired profile login is refreshed and saved under
     * `~/.alchemy` by Alchemy's auth providers, as in every Alchemy command.
     */
    make: Effect.fnUntraced(function* (input: ScanOptions) {
      const services = yield* Effect.context<Alchemist.Services>();

      const list = Effect.gen(function* () {
        const { objects, scan } = yield* checkedScan({
          requested: scannedTypes,
          scan: Alchemist.Nuke.scan({
            stack: input.stack,
            include: scannedTypes,
            ...Option.match(input.profile, { onNone: () => ({}), onSome: (name) => ({ profile: name }) }),
          }).pipe(Effect.mapError((cause) => incomplete({ source: "scan", cause }))),
        });

        const { namespaces, accountId } = yield* listNamespaces({ context: scan.context });
        const organization = yield* planetscaleOrganization({ context: scan.context });

        return {
          objects: [...objects, ...namespaces],
          logins: { cloudflareAccount: accountId, planetscaleOrganization: organization },
        } satisfies AccountView;
      }).pipe(Effect.scoped, Effect.provide(services));

      return { list };
    }),
  },
) {
  /** Layer backed by a read-only Alchemy scan of the given stack and optional profile. */
  static readonly layerScan = (options: ScanOptions) => Layer.effect(this, this.make(options));
}
