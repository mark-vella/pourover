import * as Schema from "effect/Schema";

import { CLIENT_MAINTENANCE_DELETION_PATH } from "./ClientMaintenanceDeletionApi.api.ts";
import { CaseDiagnostic } from "./ClientMaintenanceInspection.ts";
import { UserId } from "./UserId.ts";

export const CLIENT_MAINTENANCE_DELETION_PREVIEW_PATH = `${CLIENT_MAINTENANCE_DELETION_PATH}/preview`;

/** A user id, or an email address; the receiver answers 400 for an address `EmailAddress` refuses. */
export const DeletionTarget = Schema.Union([
  Schema.TaggedStruct("UserId", { userId: UserId }),
  Schema.TaggedStruct("Email", { email: Schema.NonEmptyString }),
]).pipe(Schema.toTaggedUnion("_tag"));

export type DeletionTarget = typeof DeletionTarget.Type;

/** The JSON body of a deletion preview request. */
export const DeletionPreviewRequest = Schema.Struct({ target: DeletionTarget });

/** Only a `client` account is deleted; `missing` means no auth user holds the id. */
export const DeletionAccount = Schema.Literals(["client", "not-client", "missing"]);

export type DeletionAccount = typeof DeletionAccount.Type;

/**
 * The JSON body of an admitted preview. `NoUser`: no auth user holds the address, so there is no user id to read a
 * workflow under.
 */
export const DeletionPreview = Schema.Union([
  Schema.TaggedStruct("Resolved", { userId: UserId, account: DeletionAccount, state: CaseDiagnostic }),
  Schema.TaggedStruct("NoUser", {}),
]).pipe(Schema.toTaggedUnion("_tag"));

export type DeletionPreview = typeof DeletionPreview.Type;
