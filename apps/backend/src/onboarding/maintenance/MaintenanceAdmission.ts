import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import type { AccountResolution } from "@pourover/onboarding/Client/AccountResolutionAuthority.context";
import { MaintenanceUnauthorized, MaintenanceUnavailable } from "@pourover/onboarding/ClientMaintenanceRefusal";

const MaintenanceToken = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43,512}$/));

const MaintenanceKey = Schema.Redacted(MaintenanceToken);

export const MaintenanceCredentialId = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/)).pipe(
  Schema.brand("MaintenanceCredentialId"),
);

export type MaintenanceCredentialId = typeof MaintenanceCredentialId.Type;

const ClientMaintenanceCapability = Schema.Struct({
  key: MaintenanceKey,
  credentialId: MaintenanceCredentialId,
  expiresAt: Schema.DateTimeUtcFromString,
});

export type ClientMaintenanceCapability = typeof ClientMaintenanceCapability.Type;

export const CLIENT_MAINTENANCE_KEY = "CLIENT_MAINTENANCE_KEY";

export const CLIENT_MAINTENANCE_CREDENTIAL_ID = "CLIENT_MAINTENANCE_CREDENTIAL_ID";

export const CLIENT_MAINTENANCE_EXPIRES_AT = "CLIENT_MAINTENANCE_EXPIRES_AT";

/**
 * At plan, Alchemy binds every Config value the init reads from the deploying shell into the Worker (alchemy
 * src/Platform.ts:542-546), so the read waits for the runtime.
 */
export const readClientMaintenanceCapability = Effect.gen(function* () {
  const alchemyPhase = yield* Alchemy.ALCHEMY_PHASE;

  if (alchemyPhase === "plan") {
    return Option.none<ClientMaintenanceCapability>();
  }

  return yield* Config.option(
    Config.all({
      key: Config.schema(MaintenanceKey, CLIENT_MAINTENANCE_KEY),
      credentialId: Config.schema(MaintenanceCredentialId, CLIENT_MAINTENANCE_CREDENTIAL_ID),
      expiresAt: Config.schema(Schema.DateTimeUtcFromString, CLIENT_MAINTENANCE_EXPIRES_AT),
    }),
  ).pipe(
    Effect.catchTag("ConfigError", () =>
      Effect.logWarning("Client maintenance capability invalid").pipe(
        Effect.as(Option.none<ClientMaintenanceCapability>()),
      ),
    ),
  );
});

const decodeToken = Schema.decodeUnknownOption(MaintenanceToken);

const bearerToken = (authorization: Redacted.Redacted): Option.Option<Redacted.Redacted> => {
  const parts = String.split(Redacted.value(authorization), " ");

  return parts.length === 2 && String.toLowerCase(parts[0]) === "bearer"
    ? Option.map(decodeToken(parts[1]), Redacted.make)
    : Option.none();
};

const sha256 = (key: Redacted.Redacted) =>
  Effect.tryPromise({
    try: () => crypto.subtle.digest("SHA-256", new TextEncoder().encode(Redacted.value(key))),
    catch: () => MaintenanceUnavailable.make({}),
  }).pipe(Effect.tapError(() => Effect.logWarning("Client maintenance digest failed")));

const keysMatch = Effect.fnUntraced(function* (expected: Redacted.Redacted, presented: Redacted.Redacted) {
  const expectedDigest = yield* sha256(expected);
  const presentedDigest = yield* sha256(presented);
  const expectedBytes = new DataView(expectedDigest);
  const presentedBytes = new DataView(presentedDigest);

  const difference = Array.reduce(
    Array.makeBy(expectedBytes.byteLength, (index) => expectedBytes.getUint8(index) ^ presentedBytes.getUint8(index)),
    0,
    (folded, byte) => folded | byte,
  );

  return difference === 0;
});

/** The request presented the configured capability before its expiry, whatever `writers` is. */
interface MaintenanceAdmitted {
  readonly writers: AccountResolution;
}

export type MaintenanceAdmissionService = {
  readonly admit: (input: {
    readonly authorization: Option.Option<Redacted.Redacted>;
  }) => Effect.Effect<MaintenanceAdmitted, MaintenanceUnauthorized | MaintenanceUnavailable>;
};

export class MaintenanceAdmission extends Context.Service<MaintenanceAdmission, MaintenanceAdmissionService>()(
  "@pourover/backend/onboarding/maintenance/MaintenanceAdmission",
  {
    make: Effect.fnUntraced(function* (
      capability: Option.Option<ClientMaintenanceCapability>,
      accountResolution: AccountResolution,
    ) {
      const admit = Effect.fn("MaintenanceAdmission.admit")(function* ({
        authorization,
      }: {
        readonly authorization: Option.Option<Redacted.Redacted>;
      }) {
        if (Option.isNone(capability)) {
          return yield* MaintenanceUnavailable.make({});
        }

        const { key, credentialId, expiresAt } = capability.value;
        const presented = Option.flatMap(authorization, bearerToken);

        if (Option.isNone(presented)) {
          return yield* MaintenanceUnauthorized.make({});
        }

        const matches = yield* keysMatch(key, presented.value);
        const now = yield* DateTime.now;

        if (!matches || DateTime.isGreaterThanOrEqualTo(now, expiresAt)) {
          return yield* MaintenanceUnauthorized.make({});
        }

        yield* Effect.logInfo("Client maintenance admitted").pipe(Effect.annotateLogs({ credentialId }));

        return { writers: accountResolution } satisfies MaintenanceAdmitted;
      });

      return { admit };
    }),
  },
) {
  static readonly layer = (
    capability: Option.Option<ClientMaintenanceCapability>,
    accountResolution: AccountResolution,
  ) => Layer.effect(this, this.make(capability, accountResolution));
}
