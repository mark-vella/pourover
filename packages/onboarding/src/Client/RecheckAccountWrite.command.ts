import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { StoredAttempt } from "./AccountWriteOutcome.ts";

/** Event recording that a pending account write attempt is due to be retried. */
export class AccountWriteRechecked extends Domain.Event(
  "AccountWriteRechecked",
  {
    at: Schema.DateTimeUtc,
    attempt: StoredAttempt,
  },
  { description: "The pending account write of `attempt` is due to run again." },
) {}

/** Command that triggers another pass on the currently pending account write attempt, or records nothing if none is pending. */
export class RecheckAccountWrite extends Domain.Command(
  "RecheckAccountWrite",
  {
    input: { userId: UserId },
    events: [AccountWriteRechecked],
  },
  {
    description:
      "Asks for the pending account write again: records AccountWriteRechecked under the pending attempt, and nothing when no attempt is pending.",
  },
) {}
