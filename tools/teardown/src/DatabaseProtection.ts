import type * as Alchemist from "alchemy/Alchemist";
import * as Operations from "alchemy/Alchemist/Operations";
import type { ConfiguredStack } from "alchemy/Stack";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Formatter from "effect/Formatter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as planetscaleApi from "@distilled.cloud/planetscale";
import { Credentials } from "@distilled.cloud/planetscale/Credentials";

/** PlanetScale did not change a database's deletion protection, or did not answer. */
export class ProtectionNotChanged extends Schema.TaggedError<ProtectionNotChanged, { readonly brand: unique symbol }>()(
  "ProtectionNotChanged",
  { database: Schema.String, message: Schema.String },
) {}

export type DatabaseProtectionService = {
  /**
   * Turns off PlanetScale's own deletion protection on one database, the flag `deletionProtection: true` sets
   * (`@alchemy.run/planetscale/src/Postgres/PostgresDatabase.ts:388`), which its provider's delete refuses on
   * (`deleteUnprotectedDatabase`, `@alchemy.run/planetscale/src/Util.ts:45-68`). Setting it off twice is the same as once.
   */
  readonly lift: (input: {
    readonly organization: string;
    readonly database: string;
  }) => Effect.Effect<void, ProtectionNotChanged>;
  /**
   * Turns it back on: `"on"` once PlanetScale holds it on, `"gone"` when PlanetScale no longer has the database. A deploy
   * does not do this: the provider's `diff` answers `noop` on unchanged props (`PostgresDatabase.ts:233-288`), and only
   * `reconcile` sends the flag.
   */
  readonly protect: (input: {
    readonly organization: string;
    readonly database: string;
  }) => Effect.Effect<"on" | "gone", ProtectionNotChanged>;
};

export class DatabaseProtection extends Context.Service<DatabaseProtection, DatabaseProtectionService>()(
  "@pourover/teardown/DatabaseProtection",
) {
  /**
   * PlanetScale's settings call, with the login the stack's PlanetScale provider resolves for `profile`
   * (`Alchemist/Operations.ts:302-310` builds the providers, as the census's scan does). The built context holds the
   * resolved `Credentials`, read by key, as the census reads Cloudflare's (`AccountListing.ts`, `listNamespaces`).
   */
  static readonly make = Effect.fnUntraced(function* ({
    stack,
    profile,
  }: {
    readonly stack: ConfiguredStack<unknown, unknown>;
    readonly profile: Option.Option<string>;
  }) {
    const services = yield* Effect.context<Alchemist.Services>();

    const settings = Effect.fnUntraced(
      function* ({
        organization,
        database,
        protect,
      }: {
        readonly organization: string;
        readonly database: string;
        readonly protect: boolean;
      }) {
        const context = yield* Operations.buildProviders(
          stack,
          Option.match(profile, { onNone: () => ({}), onSome: (name) => ({ profile: name }) }),
        );

        const credentials = yield* Effect.fromOption(Context.getOption(context, Credentials)).pipe(
          Effect.mapError(() => "the PlanetScale providers resolved no Credentials"),
        );

        return yield* planetscaleApi
          .updateDatabaseSettings({ organization, database, deletion_protected: protect })
          .pipe(
            Effect.as("on" as const),
            Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
            Effect.provideService(Credentials, credentials),
            Effect.provideContext(context),
          );
      },
      Effect.scoped,
      Effect.provideContext(services),
      // A defect too, such as a provider layer that dies while it builds (`Planetscale.providers()` ends in
      // `Layer.orDie`), is a change PlanetScale did not make; an interruption stays one.
      (effect, { database }) =>
        Effect.catchCause(effect, (cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.fail(ProtectionNotChanged.make({ database, message: cause.pipe(Cause.squash, Formatter.format) })),
        ),
    );

    return {
      lift: ({ organization, database }) => Effect.asVoid(settings({ organization, database, protect: false })),
      protect: ({ organization, database }) => settings({ organization, database, protect: true }),
    } satisfies DatabaseProtectionService;
  });

  static readonly layerPlanetscale = (options: Parameters<typeof DatabaseProtection.make>[0]) =>
    Layer.effect(this, this.make(options));
}

/**
 * Only the turning on of {@link DatabaseProtection}, for `teardown protect`, which may never lift a protection: lifting
 * runs only inside the production destroy (`Destroyer.ts`).
 */
export class DatabaseGuard extends Context.Service<DatabaseGuard, Pick<DatabaseProtectionService, "protect">>()(
  "@pourover/teardown/DatabaseProtection/DatabaseGuard",
) {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const { protect } = yield* DatabaseProtection;

      return { protect };
    }),
  );
}
