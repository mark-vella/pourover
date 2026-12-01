import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Tuple from "effect/Tuple";

import { CaseErasureRequest } from "@pourover/onboarding/Client/CaseStore.external";

export const CaseErasureEntry = CaseErasureRequest.mapMembers(
  Tuple.map(Schema.fieldsAssign({ recordedAt: Schema.DateTimeUtc })),
).pipe(Schema.toTaggedUnion("_tag"));

export type CaseErasureEntry = typeof CaseErasureEntry.Type;

export class LedgerStorageFailed extends Schema.TaggedError<LedgerStorageFailed, { readonly brand: unique symbol }>()(
  "LedgerStorageFailed",
  {},
) {}

const RecordErasure = Rpc.make("RecordErasure", {
  payload: CaseErasureRequest,
  success: CaseErasureEntry,
  error: LedgerStorageFailed,
});

const ListErasures = Rpc.make("ListErasures", {
  success: Schema.Array(CaseErasureEntry),
  error: LedgerStorageFailed,
});

export const CaseErasureLedgerRpcs = RpcGroup.make(RecordErasure, ListErasures);
