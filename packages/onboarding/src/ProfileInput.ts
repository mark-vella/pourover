import * as Schema from "effect/Schema";

import { Profile } from "./Profile.ts";

export const maxDisplayNameLength = 64;

/** A display name a client may save: a stored one, at most 64 Unicode code points long. */
export const DisplayNameInput = Profile.fields.displayName.check(Schema.isMaxCodePoints(maxDisplayNameLength));

/** A profile a client may save. Stored profiles, events and replies keep `Profile`. */
export const ProfileInput = Schema.Struct({ ...Profile.fields, displayName: DisplayNameInput });
