import * as Schema from "effect/Schema";

export class Forbidden extends Schema.TaggedError<Forbidden, { readonly brand: unique symbol }>()("Forbidden", {}) {}
