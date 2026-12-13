import * as UiSchema from "effect/ui/UiSchema";

/** Transient notice shown on the signed-out home page after a redirect. */
export type Notice = typeof Notice.Type;

/** Schema for transient notices shown on the signed-out home page after a redirect. */
export const Notice = UiSchema.TaggedEnum({
  AccountDeleted: {},
});
