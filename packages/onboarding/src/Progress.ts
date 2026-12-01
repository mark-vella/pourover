import * as Array from "effect/Array";
import * as Schema from "effect/Schema";

import { Profile } from "./Profile.ts";

export const Step = Schema.Literals(["profile", "terms", "submit"]);

export type Step = typeof Step.Type;

const ProgressState = Schema.Literals(["not-started", "in-progress", "churned", "finishing", "completed"]);

const AccountWriteProgress = Schema.Literals(["pending", "resolution-required", "abandoned"]);

/** `accountWrite` is present only while `finishing`. A reply without it, from an older Worker, is pending. */
export const Progress = Schema.Struct({
  state: ProgressState,
  profile: Schema.optionalKey(Profile),
  termsAcceptedAt: Schema.optionalKey(Schema.DateTimeUtc),
  submittedAt: Schema.optionalKey(Schema.DateTimeUtc),
  accountWrite: Schema.optionalKey(AccountWriteProgress),
  next: Schema.Array(Step),
});

export type Progress = typeof Progress.Type;

/** An expired account case or a deleted account, whose personal data is erased or being erased. No other progress is `not-started` with no step to take. */
export const isErased = (progress: Progress): boolean =>
  progress.state === "not-started" && Array.isReadonlyArrayEmpty(progress.next);

/** Whether `frame` drops the profile an earlier frame showed. */
export const dropsShownProfile = (profileShown: boolean, frame: Progress): boolean =>
  profileShown && frame.profile === undefined;
