import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

export class MaintenanceDeletionAuthority extends Domain.RequestContext<MaintenanceDeletionAuthority>()(
  "Pourover/Onboarding/MaintenanceDeletionAuthority",
  Schema.Literal("maintenance"),
) {}
