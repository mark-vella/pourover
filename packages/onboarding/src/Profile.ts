import * as Schema from "effect/Schema";

import { CountryCode } from "./CountryCode.ts";

export const Profile = Schema.Struct({
  displayName: Schema.Trimmed.check(Schema.isNonEmpty()),
  countryCode: CountryCode,
});

export type Profile = typeof Profile.Type;
