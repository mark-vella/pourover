import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import type { State } from "alchemy/State";
import type { ResourceState } from "alchemy/State/ResourceState";
import * as Array from "effect/Array";
import * as Console from "effect/Console";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

import { AccountListing, type AccountListingService, deleteKeyOf } from "../../src/AccountListing.ts";
import {
  DatabaseProtection,
  type DatabaseProtectionService,
  ProtectionNotChanged,
} from "../../src/DatabaseProtection.ts";
import { Destroyer } from "../../src/Destroyer.ts";
import { type NotOursSending, type OwnedStack, namedTypes, rowTypes } from "../../src/OwnedName.ts";
import type { Production } from "../../src/TeardownChecks.ts";
import type { Fixture, FixtureObject, FixtureRow } from "./fixture.ts";

/**
 * The account a test run deletes from: its objects and state rows, both changed in place by the fake providers, the
 * databases whose PlanetScale protection is on, and the deletes begun, in order. A delete of a name in `hangingDeletes`
 * never answers.
 */
export type World = {
  objects: globalThis.Array<FixtureObject>;
  readonly state: globalThis.Record<string, globalThis.Record<string, globalThis.Record<string, ResourceState>>>;
  deletionProtected: globalThis.Array<string>;
  readonly failingDeletes: ReadonlyArray<string>;
  readonly hangingDeletes: ReadonlyArray<string>;
  readonly begun: globalThis.Array<string>;
  /** A row written into the state when the first delete begins, as a deploy beside the teardown would. */
  readonly arrivesDuring: Option.Option<FixtureRow>;
  /** Whether PlanetScale's settings call answers `on` for a database already deleted. */
  readonly settingsAfterDelete: boolean;
};

const created = (row: FixtureRow): ResourceState => {
  const base = {
    resourceType: row.type,
    namespace: undefined,
    fqn: row.fqn,
    logicalId: row.fqn,
    instanceId: row.instanceId,
    providerVersion: 0,
    downstream: Array.copy(row.downstream ?? []),
    bindings: [],
    props: {},
    attr: row.attr ?? {},
    // Alchemy stores `destroy` for a resource no policy decorates (`alchemy/src/Resource.ts:459`, `:578-580`).
    removalPolicy: row.removalPolicy ?? "destroy",
  };

  return row.status === "deleting" ? { ...base, status: "deleting" } : { ...base, status: "created" };
};

export const worldOf = (fixture: Fixture): World => ({
  objects: [...fixture.objects],
  state: Record.map(
    Array.groupBy(fixture.rows, ({ stack }) => stack),
    (ofStack) =>
      Record.map(
        Array.groupBy(ofStack, ({ stage }) => stage),
        (ofStage) => Record.fromEntries(Array.map(ofStage, (row) => [row.fqn, created(row)])),
      ),
  ),
  deletionProtected: Array.copy(fixture.deletionProtected ?? []),
  failingDeletes: fixture.failingDeletes ?? [],
  hangingDeletes: fixture.hangingDeletes ?? [],
  begun: [],
  arrivesDuring: Option.fromNullishOr(fixture.arrivesDuring),
  settingsAfterDelete: fixture.settingsAfterDelete === "on",
});

const StoredAttr = Schema.Record(Schema.String, Schema.String);

/** The world as a fixture again, for the next run: rows a destroy left keep their status and policy. */
export const fixtureOf = (world: World, fixture: Fixture): Fixture => ({
  ...fixture,
  objects: world.objects,
  rows: Array.flatMap(Record.toEntries(world.state), ([stack, stages]) =>
    Array.flatMap(Record.toEntries(stages), ([stage, rows]) =>
      Array.map(Record.values(rows), (row): FixtureRow => ({
        stack,
        stage,
        fqn: row.fqn,
        type: row.resourceType,
        instanceId: row.instanceId,
        attr: Option.getOrElse(Schema.decodeUnknownOption(StoredAttr)(row.attr), () => ({})),
        removalPolicy: row.removalPolicy ?? "destroy",
        downstream: row.downstream,
        status: row.status === "deleting" ? "deleting" : "created",
      })),
    ),
  ),
  deletionProtected: world.deletionProtected,
});

class FakeDeleteFailed extends Schema.TaggedError<FakeDeleteFailed, { readonly brand: unique symbol }>()(
  "FakeDeleteFailed",
  {
    message: Schema.String,
  },
) {}

/** The attributes a row of each fake type stores its cloud name in, as the real providers do (`AccountListing.ts`). */
type FakeAttributes = {
  readonly workerName?: string;
  readonly name?: string;
  readonly title?: string;
  readonly bucketName?: string;
  readonly zoneId?: string;
};

interface Fake extends Resource<string, {}, FakeAttributes> {}

/** What an object of the world is deleted by: its key, or its name when it has none. */
const keyOf = (object: FixtureObject) => object.key ?? object.name;

/**
 * The provider of one type over the world. Its delete removes the object whose key is the one its state row names
 * (`deleteKeyOf`), and with a Worker the Durable Object namespaces and Workflows it hosts, as Cloudflare deletes them
 * with their script (inferred). It fails for a key in `failingDeletes`, never answers for one in `hangingDeletes`, and
 * fails for a database whose PlanetScale protection is on, as the real provider's delete does
 * (`deleteUnprotectedDatabase`, `@alchemy.run/planetscale/src/Util.ts:45-68`).
 */
const fakeProvider = (world: World, type: string) =>
  Provider.succeed(Resource<Fake>(type), {
    reconcile: () => Effect.fail(FakeDeleteFailed.make({ message: `${type} cannot be deployed in a teardown test` })),
    delete: ({ output }) =>
      Option.match(deleteKeyOf({ type, attributes: output }), {
        onNone: () => Effect.void,
        onSome: (key) =>
          Effect.suspend(() => {
            const first = Array.isReadonlyArrayEmpty(world.begun);

            world.begun.push(key);

            if (first && Option.isSome(world.arrivesDuring)) {
              const row = world.arrivesDuring.value;
              const ofStack = (world.state[row.stack] ??= {});
              const ofStage = (ofStack[row.stage] ??= {});

              ofStage[row.fqn] = created(row);
            }

            if (Array.contains(world.hangingDeletes, key)) {
              return Effect.never;
            }

            if (Array.contains(world.failingDeletes, key)) {
              return Effect.fail(FakeDeleteFailed.make({ message: `${type} ${key} did not answer` }));
            }

            if (type === "Planetscale.PostgresDatabase" && Array.contains(world.deletionProtected, key)) {
              return Effect.fail(
                FakeDeleteFailed.make({ message: `Planetscale database "${key}" has deletion protection enabled.` }),
              );
            }

            return Effect.sync(() => {
              world.objects = Array.filter(
                world.objects,
                (object) =>
                  !(
                    (object.type === type && keyOf(object) === key) ||
                    (type === "Cloudflare.Worker" && object.host === key)
                  ),
              );
            });
          }),
      }),
  });

/** A provider for every type a test row names, all over one world. */
const fakeProviders = (world: World) =>
  Function.pipe(
    [...namedTypes, ...rowTypes, "Alchemy.Random"],
    Array.map((type) => fakeProvider(world, type)),
    Array.reduce(Layer.empty, (merged, layer) => Layer.merge(merged, layer)),
  );

/** The accounts a test listing reaches: the organization the fixture rows name, and one Cloudflare account. */
export const logins = { cloudflareAccount: "account-1", planetscaleOrganization: "acme" } as const;

/**
 * The world as the census's scan lists it, each object with the key its provider deletes it by, and each database with
 * its deletion flag, in the organization the fixture rows name.
 */
export const listingOf = (world: World) =>
  AccountListing.of({
    list: Effect.sync(() => ({
      logins,
      objects: Array.map(world.objects, (object) => ({
        type: object.type,
        name: object.name,
        host: Option.fromNullishOr(object.host),
        zone: Option.fromNullishOr(object.zone),
        key: object.type === "Cloudflare.DurableObjectNamespace" ? Option.none() : Option.some(keyOf(object)),
        protection:
          object.type === "Planetscale.PostgresDatabase"
            ? Option.some({ on: Array.contains(world.deletionProtected, object.name), organization: "acme" })
            : Option.none(),
      })),
    })),
  });

class FakeLiftDied extends Schema.TaggedError<FakeLiftDied, { readonly brand: unique symbol }>()("FakeLiftDied", {
  message: Schema.String,
}) {}

/**
 * PlanetScale's settings call over the world: `lift` turns a database's protection off, or fails as a 503 does, or
 * turns it off and then dies; `protect` turns it on again and answers `gone` for a database the world no longer holds,
 * or fails, or never answers. With `protectDelay`, `protect` first writes `PlanetScale settings call begun` to standard
 * error and waits that long, so a test can signal the run while the protection is turned back on.
 */
export const protectionOf = (
  world: World,
  {
    lift,
    protect,
    protectDelay,
  }: {
    readonly lift?: "fails" | "dies" | undefined;
    readonly protect?: "fails" | "hangs" | undefined;
    readonly protectDelay?: Duration.Duration | undefined;
  } = {},
): DatabaseProtectionService => {
  const off = (database: string) =>
    Effect.sync(() => {
      world.deletionProtected = Array.filter(world.deletionProtected, (name) => name !== database);
    });

  const lifting = ({ database }: { readonly database: string }) =>
    Match.value(lift).pipe(
      Match.when("fails", () =>
        Effect.fail(ProtectionNotChanged.make({ database, message: "PlanetScale answered 503" })),
      ),
      Match.when("dies", () =>
        Effect.andThen(off(database), Effect.die(FakeLiftDied.make({ message: "the settings call crashed" }))),
      ),
      Match.orElse(() => off(database)),
    );

  const protecting = ({ database }: { readonly database: string }) =>
    Effect.sync(() => {
      const held = Array.some(
        world.objects,
        (object) => object.type === "Planetscale.PostgresDatabase" && object.name === database,
      );

      if (held && !Array.contains(world.deletionProtected, database)) {
        world.deletionProtected.push(database);
      }

      return held || world.settingsAfterDelete ? ("on" as const) : ("gone" as const);
    });

  const answering = (input: { readonly database: string }) =>
    Match.value(protect).pipe(
      Match.when("fails", () =>
        Effect.fail(ProtectionNotChanged.make({ database: input.database, message: "PlanetScale answered 503" })),
      ),
      Match.when("hangs", () => Effect.never),
      Match.orElse(() => protecting(input)),
    );

  return {
    lift: lifting,
    protect: (input) =>
      protectDelay === undefined
        ? answering(input)
        : Console.error("PlanetScale settings call begun").pipe(
            // oxlint-disable-next-line no-restricted-properties -- this fake runs inside the real teardown child process, which the test signals while the call is open, so the call must stay open in real time; a TestClock in the test process does not drive it.
            Effect.andThen(Effect.sleep(protectDelay)),
            Effect.andThen(answering(input)),
          ),
  };
};

/**
 * The real {@link Destroyer} over the world: fake providers and the world's state, read back through `catalogue`, with
 * `listing`, the world's own unless given, and `protection`. It needs Alchemy's services and a `Cli`.
 */
export const destroyerOf = ({
  world,
  state,
  catalogue,
  protection,
  listing = listingOf(world),
}: {
  readonly world: World;
  readonly state: Layer.Layer<State>;
  readonly catalogue: {
    readonly stacks: ReadonlyArray<OwnedStack>;
    readonly notOursSending: ReadonlyArray<NotOursSending>;
    readonly production: Production;
  };
  readonly protection: DatabaseProtectionService;
  readonly listing?: AccountListingService;
}) =>
  Destroyer.layerWith({ providers: fakeProviders(world), state, profile: Option.none(), ...catalogue }).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(AccountListing, listing),
        Layer.succeed(DatabaseProtection, DatabaseProtection.of(protection)),
      ),
    ),
  );
