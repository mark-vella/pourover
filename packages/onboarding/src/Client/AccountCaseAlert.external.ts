import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";

export const AccountCaseAlertStage = Schema.Literals(["review", "final-notice", "expired"]);

export type AccountCaseAlertStage = typeof AccountCaseAlertStage.Type;

export class AccountCaseAlert extends Domain.ExternalSystem(
  "AccountCaseAlert",
  {
    raise: { args: { userId: UserId, stage: AccountCaseAlertStage, expiresAt: Schema.DateTimeUtc } },
  },
  { description: "Where an account case's review, final-notice and expiry alerts go." },
) {}
