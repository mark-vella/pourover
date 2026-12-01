import { defineMessageUnion } from "foldkit/message";

export const OutMessage = defineMessageUnion({
  LostSession: {},
  DeletedAccount: {},
});
