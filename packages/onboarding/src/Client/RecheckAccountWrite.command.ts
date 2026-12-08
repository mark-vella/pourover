import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { StoredAttempt } from "./AccountWriteOutcome.ts";

export class AccountWriteRechecked extends Domain.Event(
  "AccountWriteRechecked",
  {
    at: Schema.DateTimeUtc,
    attempt: StoredAttempt,
  },
  { description: "The pending account write of `attempt` is due to run again." },
) {}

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
