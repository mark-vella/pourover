import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as Cloudflare from "@alchemy.run/cloudflare";

import { NormalizedEmail } from "@pourover/auth/BackofficeRpcs";
import { AccessIssuer } from "@pourover/backend/access/AccessAssertion";
import {
  BACKOFFICE_ACCESS_AUDIENCE,
  BACKOFFICE_ACCESS_ISSUER,
  BACKOFFICE_OWNER_EMAIL,
  PUBLIC_BACKOFFICE_URL,
} from "@pourover/backend/access/BackofficeAccess";
import type { AuthWorker } from "@pourover/backend/auth/binding";
import type { BackofficeGateway } from "@pourover/backend/backoffice/binding";
import { compatibility } from "@pourover/backend/compatibility";
import { WwwBackoffice } from "@pourover/www-backoffice/binding";

export type BackofficeSetup = { readonly ownerEmail: string; readonly issuer: string };

export const readBackofficeSetup = Config.all({
  ownerEmail: Config.schema(NormalizedEmail, BACKOFFICE_OWNER_EMAIL),
  issuer: Config.schema(AccessIssuer, BACKOFFICE_ACCESS_ISSUER),
}).pipe(
  Effect.map(Option.some<BackofficeSetup>),
  Effect.catchTag("ConfigError", () =>
    Effect.logWarning("Backoffice not deployed: set BACKOFFICE_OWNER_EMAIL and BACKOFFICE_ACCESS_ISSUER").pipe(
      Effect.as(Option.none<BackofficeSetup>()),
    ),
  ),
);

export type AuthWorkerResource = Effect.Success<typeof AuthWorker>;

export type BackofficeGatewayResource = Effect.Success<typeof BackofficeGateway>;

export const composeBackoffice = Effect.fn("composeBackoffice")(function* (
  { ownerEmail, issuer }: BackofficeSetup,
  auth: AuthWorkerResource,
  gateway: BackofficeGatewayResource,
) {
  const access = yield* Cloudflare.Access.Application("BackofficeAccess", {
    type: "self_hosted",
    policies: [{ decision: "allow", include: [{ email: ownerEmail }] }],
  });

  const website = yield* WwwBackoffice(gateway, compatibility, access);

  const bindings = [
    { type: "plain_text" as const, name: BACKOFFICE_OWNER_EMAIL, text: ownerEmail },
    { type: "plain_text" as const, name: BACKOFFICE_ACCESS_ISSUER, text: issuer },
    { type: "plain_text" as const, name: BACKOFFICE_ACCESS_AUDIENCE, text: access.aud.as<string>() },
    { type: "plain_text" as const, name: PUBLIC_BACKOFFICE_URL, text: website.url.as<string>() },
  ];

  yield* auth.bind`BACKOFFICE`({ bindings });
  yield* gateway.bind`BACKOFFICE`({ bindings });

  return { website, access };
});
