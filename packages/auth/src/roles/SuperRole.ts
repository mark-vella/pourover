import * as Schema from "effect/Schema";

export const SuperRole = Schema.Literal("superadmin");

export type SuperRole = typeof SuperRole.Type;
