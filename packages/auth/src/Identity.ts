import * as Schema from "effect/Schema";

import { ClientRole } from "./roles/ClientRole.ts";
import { SuperRole } from "./roles/SuperRole.ts";

// @public -- part of the `@pourover/auth/Identity` contract.
export const ApplicationRole = Schema.Union([ClientRole, SuperRole]);

export type ApplicationRole = typeof ApplicationRole.Type;

export const AccountStatus = Schema.Literals(["created", "onboarded"]);

export type AccountStatus = typeof AccountStatus.Type;

export const Actor = Schema.Struct({
  userId: Schema.NonEmptyString,
  role: ApplicationRole,
  status: AccountStatus,
  /** When the session row was created, which only a sign-in does. Absent for an impersonated session. */
  sessionStartedAt: Schema.optionalKey(Schema.DateTimeUtc),
});

export type Actor = typeof Actor.Type;
