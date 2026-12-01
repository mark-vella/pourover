import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { NormalizedEmail } from "@pourover/auth/BackofficeRpcs";

import { type AccessApplication, AccessAudience, AccessIssuer } from "./AccessAssertion.ts";

export const BACKOFFICE_OWNER_EMAIL = "BACKOFFICE_OWNER_EMAIL";

export const BACKOFFICE_ACCESS_ISSUER = "BACKOFFICE_ACCESS_ISSUER";

export const BACKOFFICE_ACCESS_AUDIENCE = "BACKOFFICE_ACCESS_AUDIENCE";

export const PUBLIC_BACKOFFICE_URL = "PUBLIC_BACKOFFICE_URL";

export type BackofficeAccess = {
  /** Normalized as the assertion's and the account's emails are. */
  readonly ownerEmail: string;
  readonly application: AccessApplication;
};

const backofficeAccess = Config.all({
  ownerEmail: Config.schema(NormalizedEmail, BACKOFFICE_OWNER_EMAIL),
  issuer: Config.schema(AccessIssuer, BACKOFFICE_ACCESS_ISSUER),
  audience: Config.schema(AccessAudience, BACKOFFICE_ACCESS_AUDIENCE),
});

/**
 * `None` means a missing, partial or invalid configuration, and every backoffice operation fails closed as
 * unavailable. It never fails init, which would also take down sign-in and the actor lookup on the same Worker.
 */
export const readBackofficeAccess = Effect.gen(function* () {
  const alchemyPhase = yield* Alchemy.ALCHEMY_PHASE;

  if (alchemyPhase === "plan") {
    return Option.none<BackofficeAccess>();
  }

  return yield* backofficeAccess.pipe(
    Effect.map(({ ownerEmail, issuer, audience }) =>
      Option.some<BackofficeAccess>({ ownerEmail, application: { issuer, audience } }),
    ),
    Effect.catchTag("ConfigError", () =>
      Effect.logWarning("Backoffice access unconfigured").pipe(Effect.as(Option.none<BackofficeAccess>())),
    ),
  );
});

const WebsiteUrl = Schema.URL.check(
  Schema.makeFilter(
    (url) => (url.protocol === "https:" || url.protocol === "http:") && url.host.length > 0 && url.origin !== "null",
  ),
);

export const readBackofficeUrl = Config.option(Config.schema(WebsiteUrl, PUBLIC_BACKOFFICE_URL)).pipe(
  Effect.catchTag("ConfigError", () => Effect.logWarning("Backoffice URL invalid").pipe(Effect.as(Option.none<URL>()))),
);
