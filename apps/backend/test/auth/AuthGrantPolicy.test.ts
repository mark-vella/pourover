import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as Array from "effect/Array";
import * as Record from "effect/Record";

import { describe, expect, it } from "@effect/vitest";

import * as schema from "@pourover/db/schema";

import { Census, authGrantPolicy, censusOf, desiredGrants } from "../../src/auth/AuthGrantPolicy.ts";

describe("AuthGrantPolicy", () => {
  it("classifies every table the schema package declares", () => {
    const declared = Array.flatMap(Record.values(schema), (value) => (is(value, PgTable) ? [getTableName(value)] : []));

    expect(censusOf(authGrantPolicy, [...declared, ...authGrantPolicy.denied])).toEqual(Census.Classified());
  });

  it("fails a relation the policy has not decided", () => {
    expect(
      censusOf(authGrantPolicy, ["user", "session", "account", "verification", "__alchemy_migrations", "billing"]),
    ).toEqual(Census.Unclassified({ unclassified: ["billing"], missingAllowed: [], overlapping: [] }));
  });

  it("fails when an allowed table is missing or also denied", () => {
    expect(
      censusOf({ ...authGrantPolicy, denied: [...authGrantPolicy.denied, "session"] }, [
        "user",
        "session",
        "verification",
        "__alchemy_migrations",
        "__alchemy_migrations_id_seq",
      ]),
    ).toEqual(Census.Unclassified({ unclassified: [], missingAllowed: ["account"], overlapping: ["session"] }));
  });

  it("grants exactly row CRUD on the four auth tables", () => {
    expect(Array.map(desiredGrants(authGrantPolicy), ({ relation, privilege }) => `${relation}/${privilege}`)).toEqual([
      "account/DELETE",
      "account/INSERT",
      "account/SELECT",
      "account/UPDATE",
      "session/DELETE",
      "session/INSERT",
      "session/SELECT",
      "session/UPDATE",
      "user/DELETE",
      "user/INSERT",
      "user/SELECT",
      "user/UPDATE",
      "verification/DELETE",
      "verification/INSERT",
      "verification/SELECT",
      "verification/UPDATE",
    ]);
  });
});
