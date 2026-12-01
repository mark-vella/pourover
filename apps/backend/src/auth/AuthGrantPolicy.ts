import { getTableName } from "drizzle-orm";
import * as Array from "effect/Array";
import * as Data from "effect/Data";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";

import { account, session, user, verification } from "@pourover/db/schema";

export const TablePrivilege = Schema.Literals(["SELECT", "INSERT", "UPDATE", "DELETE"]);

export type TablePrivilege = typeof TablePrivilege.Type;

export const Grant = Schema.Struct({ relation: Schema.String, privilege: TablePrivilege });

export type Grant = typeof Grant.Type;

export const AuthGrantPolicy = Schema.Struct({
  schema: Schema.Literal("public"),
  allowed: Schema.Array(Schema.Struct({ relation: Schema.String, privileges: Schema.Array(TablePrivilege) })),
  denied: Schema.Array(Schema.String),
});

export type AuthGrantPolicy = typeof AuthGrantPolicy.Type;

const crud: ReadonlyArray<TablePrivilege> = ["SELECT", "INSERT", "UPDATE", "DELETE"];

export const authGrantPolicy: AuthGrantPolicy = {
  schema: "public",
  allowed: Array.map([user, session, account, verification], (table) => ({
    relation: getTableName(table),
    privileges: crud,
  })),
  // Alchemy's migration history and its id sequence (`@alchemy.run/sql` Migrations), which live in the public schema.
  denied: ["__alchemy_migrations", "__alchemy_migrations_id_seq"],
};

const byGrant = Order.mapInput(Order.String, (grant: Grant) => `${grant.relation}\u0000${grant.privilege}`);

export const sortGrants = (grants: ReadonlyArray<Grant>): ReadonlyArray<Grant> =>
  Array.dedupeWith(Array.sort(grants, byGrant), (a, b) => a.relation === b.relation && a.privilege === b.privilege);

export const desiredGrants = (policy: AuthGrantPolicy): ReadonlyArray<Grant> =>
  sortGrants(
    Array.flatMap(policy.allowed, ({ relation, privileges }) =>
      Array.map(privileges, (privilege) => ({ relation, privilege })),
    ),
  );

export const grantKey = (grant: Grant) => `${grant.relation}/${grant.privilege}`;

export const differenceOf = (grants: ReadonlyArray<Grant>, without: ReadonlyArray<Grant>): ReadonlyArray<Grant> => {
  const excluded = new Set(Array.map(without, grantKey));

  return Array.filter(grants, (grant) => !excluded.has(grantKey(grant)));
};

export type Census = Data.TaggedEnum<{
  Classified: {};
  Unclassified: {
    readonly unclassified: ReadonlyArray<string>;
    readonly missingAllowed: ReadonlyArray<string>;
    readonly overlapping: ReadonlyArray<string>;
  };
}>;

export const Census = Data.taggedEnum<Census>();

// Every relation in the application schema is either allowed or explicitly denied; a new relation fails until the
// policy decides it.
export const censusOf = (policy: AuthGrantPolicy, inventory: ReadonlyArray<string>): Census => {
  const allowed = new Set(Array.map(policy.allowed, ({ relation }) => relation));
  const denied = new Set(policy.denied);
  const present = new Set(inventory);

  const unclassified = Array.sort(
    Array.filter(inventory, (relation) => !allowed.has(relation) && !denied.has(relation)),
    Order.String,
  );

  const missingAllowed = Array.sort(
    Array.filter([...allowed], (relation) => !present.has(relation)),
    Order.String,
  );

  const overlapping = Array.sort(
    Array.filter([...allowed], (relation) => denied.has(relation)),
    Order.String,
  );

  return unclassified.length === 0 && missingAllowed.length === 0 && overlapping.length === 0
    ? Census.Classified()
    : Census.Unclassified({ unclassified, missingAllowed, overlapping });
};
