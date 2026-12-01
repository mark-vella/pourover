import * as Alchemist from "alchemy/Alchemist";
import { LoggingCli } from "alchemy/Cli/LoggingCli";
import * as Interaction from "alchemy/Interaction";
import { InMemoryService, State } from "alchemy/State";
import * as Provisioning from "alchemy/State/Provisioning";
import * as Array from "effect/Array";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as NodeServices from "@effect/platform-node/NodeServices";

import { AccountListing, CensusIncomplete } from "../../src/AccountListing.ts";
import { runTeardownWith } from "../../src/Cli.ts";
import { DatabaseGuard, DatabaseProtection, type DatabaseProtectionService } from "../../src/DatabaseProtection.ts";
import { type Deletion, WritingAccount } from "../../src/Deletion.ts";
import { ReadOnlyAccount } from "../../src/ReadOnly.ts";
import { notOurs, notOursSending, production, stacks } from "./catalogue.ts";
import { Fixture } from "./fixture.ts";
import { destroyerOf, fixtureOf, listingOf, protectionOf, worldOf } from "./world.ts";

/**
 * An account with no state store, opened the way `@alchemy.run/cloudflare`'s `state()` opens one it cannot find: its
 * init ends in Alchemy's own `Provisioning.deployMissing`, whose deploy runs as an `interaction.task`, and dies on any
 * failure (`StateStore/State.ts:99-102`, `:182-184`, `:270-277`). The deploy writes `CENSUS_CREATED`, so the test sees
 * whether it ran, and leaves an empty store.
 */
const missingStore = Layer.effect(
  State,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const marker = yield* Config.String("CENSUS_CREATED");
    const interaction = yield* Interaction.Interaction;

    const deploy = interaction.task(
      { label: "Deploying Cloudflare State Store 'alchemy-state-store'" },
      fs.writeFileString(marker, "deployed").pipe(Effect.as(InMemoryService())),
    );

    return yield* Provisioning.deployMissing(
      { backend: "cloudflare", label: "Cloudflare State Store 'alchemy-state-store'" },
      deploy,
    );
  }).pipe(Effect.orDie),
);

/**
 * A machine with no cached login for a store that serves: the Cloudflare store's init runs its login, as the task
 * `@alchemy.run/cloudflare/src/StateStore/State.ts:594-595` names it, which writes `CENSUS_CREATED` here.
 */
const storeWithoutLogin = Layer.effect(
  State,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const marker = yield* Config.String("CENSUS_CREATED");
    const interaction = yield* Interaction.Interaction;

    return yield* interaction.task(
      { label: "Refreshing Cloudflare State Store credentials" },
      fs.writeFileString(marker, "logged in").pipe(Effect.as(InMemoryService())),
    );
  }).pipe(Effect.orDie),
);

class StoreBroken extends Schema.TaggedError<StoreBroken, { readonly brand: unique symbol }>()("StoreBroken", {
  message: Schema.String,
}) {}

/** A store that fails to open with an error of its own, as a wrong profile or an expired login does. */
const brokenStore = Layer.effect(State, Effect.die(StoreBroken.make({ message: "the stand-in store is broken" })));

const stores = { missing: missingStore, "no-login": storeWithoutLogin, broken: brokenStore } as const;

/** Where a deleting run's protection lift writes, so a test sees whether it ran. */
const liftLog = Config.option(Config.String("TEARDOWN_LIFTS"));

/**
 * The real `teardown` command over the account in `CENSUS_FIXTURE`: a stand-in listing and Alchemy's in-memory state,
 * read by the census and deleted from by Alchemy's own destroy over fake providers. The account is written back when
 * the run ends, so a second run of a deleting command starts where the first stopped.
 */
const setup = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Config.String("CENSUS_FIXTURE");
  const lifts = yield* liftLog;
  const text = yield* fs.readFileString(path);
  const fixture = yield* Schema.decodeEffect(Schema.fromJsonString(Fixture))(text);
  const world = worldOf(fixture);

  yield* Effect.addFinalizer(() =>
    Schema.encodeEffect(Schema.fromJsonString(Fixture))(fixtureOf(world, fixture)).pipe(
      Effect.flatMap((written) => fs.writeFileString(path, written)),
      Effect.orDie,
    ),
  );

  const state = Layer.succeed(State, InMemoryService(world.state));

  const list = Array.isReadonlyArrayNonEmpty(fixture.failures)
    ? Effect.fail(CensusIncomplete.make({ failures: fixture.failures }))
    : listingOf(world).list;

  const account = () =>
    ReadOnlyAccount.of({
      account: Layer.mergeAll(
        Layer.succeed(AccountListing, AccountListing.of({ list })),
        fixture.store === undefined ? state : stores[fixture.store],
      ),
      services: Layer.mergeAll(NodeServices.layer, Interaction.layerNonInteractive()),
    });

  const protect = Match.value(fixture).pipe(
    Match.when({ protectFails: true }, () => "fails" as const),
    Match.when({ protectHangs: true }, () => "hangs" as const),
    Match.orElse(() => undefined),
  );

  const fake = protectionOf(world, {
    lift: fixture.liftFails,
    protect,
    protectDelay: Option.getOrUndefined(Option.map(Option.fromNullishOr(fixture.protectDelayMillis), Duration.millis)),
  });

  // Each lift is written down, so a test sees whether one ran.
  const protection: DatabaseProtectionService = {
    lift: (input) =>
      Effect.andThen(
        Option.match(lifts, {
          onNone: () => Effect.void,
          onSome: (file) => fs.writeFileString(file, `${input.database}\n`, { flag: "a" }).pipe(Effect.orDie),
        }),
        fake.lift(input),
      ),
    protect: fake.protect,
  };

  const services = Layer.mergeAll(Alchemist.layer(), LoggingCli.pipe(Layer.provide(NodeServices.layer)));

  const writer = ({ deletion }: { readonly deletion: Deletion }) =>
    WritingAccount.of({
      deletion,
      account: destroyerOf({ world, state, catalogue: { stacks, notOursSending, production }, protection }),
      services,
    });

  const guard = () =>
    DatabaseGuard.layer.pipe(Layer.provide(Layer.succeed(DatabaseProtection, DatabaseProtection.of(protection))));

  const deadline = Option.map(Option.fromNullishOr(fixture.protectionDeadlineMillis), Duration.millis);

  return {
    stacks,
    notOurs,
    notOursSending,
    production,
    account,
    writer,
    guard,
    ...Option.match(deadline, { onNone: () => ({}), onSome: (protectionDeadline) => ({ protectionDeadline }) }),
  };
});

runTeardownWith(setup);
