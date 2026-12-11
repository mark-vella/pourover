import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { CountryCode } from "@pourover/onboarding/CountryCode";
import type { Profile } from "@pourover/onboarding/Profile";
import { DisplayNameInput, ProfileInput, maxDisplayNameLength } from "@pourover/onboarding/ProfileInput";
import { Rule, makeRules, validate } from "@pourover/ui-www/Field";

import type { OnboardingPageModel } from "./model.ts";

/** Validator that trims the onboarding display name and checks it is non-empty and within the maximum character length. */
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

/** Validator that checks the onboarding country code against supported `CountryCode` literals. */
export const validateCountryCode = validate(
  makeRules({ required: "Country is required", rules: [Rule.oneOf(CountryCode.literals, "Choose a country")] }),
);

const decodeProfile = Schema.decodeUnknownOption(ProfileInput);

/** Decodes a valid `Profile` from the onboarding form fields, or returns `Option.none()` when incomplete. */
export const profileOf = (model: OnboardingPageModel): Option.Option<Profile> =>
  decodeProfile({ displayName: String.trim(model.displayName.value), countryCode: model.countryCode.value });

/** Reports whether the onboarding profile form currently decodes to a complete `Profile`. */
export const isProfileComplete = (model: OnboardingPageModel): boolean => Option.isSome(profileOf(model));
