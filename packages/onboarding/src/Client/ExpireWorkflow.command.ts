import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

import { UserId } from "../UserId.ts";
import { Generation } from "./Generation.ts";

export class WorkflowExpired extends Domain.Event(
  "WorkflowExpired",
  {
    generation: Generation,
    at: Schema.DateTimeUtc,
  },
  {
    description:
      "The abandoned workflow of `generation` expired, so it is back to NotStarted and its history is erased next.",
  },
) {}

export class ExpireWorkflow extends Domain.Command(
  "ExpireWorkflow",
  {
    target: UserId,
    input: { generation: Generation },
    events: [WorkflowExpired],
  },
  {
    description:
      "Expires an abandoned workflow: records WorkflowExpired while the incomplete or churned workflow is of `generation`, and nothing otherwise.",
  },
) {}
