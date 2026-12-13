import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { CountryCode } from "@pourover/onboarding/CountryCode";
import type { Profile } from "@pourover/onboarding/Profile";
import { DisplayNameInput, ProfileInput, maxDisplayNameLength } from "@pourover/onboarding/ProfileInput";
import { Rule, makeRules, validate } from "@pourover/ui-www/Field";

import type { OnboardingPageModel } from "./model.ts";

export const validateDisplayName = validate(
  makeRules({
    required: "Display name is required",
    isEmpty: Function.flow(String.trim, String.isEmpty),
    rules: [
      Rule.fromSchema(
        Schema.Trim.pipe(Schema.decodeTo(DisplayNameInput)),
        `Display name must be at most ${maxDisplayNameLength} characters`,
      ),
    ],
  }),
);

export const validateCountryCode = validate(
  makeRules({ required: "Country is required", rules: [Rule.oneOf(CountryCode.literals, "Choose a country")] }),
);

const decodeProfile = Schema.decodeUnknownOption(ProfileInput);

export const profileOf = (model: OnboardingPageModel): Option.Option<Profile> =>
  decodeProfile({ displayName: String.trim(model.displayName.value), countryCode: model.countryCode.value });

export const isProfileComplete = (model: OnboardingPageModel): boolean => Option.isSome(profileOf(model));
