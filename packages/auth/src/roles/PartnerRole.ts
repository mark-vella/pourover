import * as Schema from "effect/Schema";

export const PartnerRole = Schema.Literals(["partner-admin", "partner-employee"]);

export type PartnerRole = typeof PartnerRole.Type;

export const PartnerMembership = Schema.Struct({
  userId: Schema.NonEmptyString,
  partnerId: Schema.NonEmptyString,
  role: PartnerRole,
});

export type PartnerMembership = typeof PartnerMembership.Type;
