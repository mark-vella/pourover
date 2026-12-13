import * as UiSchema from "@effect/ui/UiSchema";

/** What the signed-out home page tells a visitor the app just sent there. */
export const Notice = UiSchema.TaggedEnum({
  AccountDeleted: {},
});

export type Notice = typeof Notice.Type;
