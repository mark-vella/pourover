import * as Schema from "effect/Schema";

export const ClientRole = Schema.Literal("client");

export type ClientRole = typeof ClientRole.Type;
