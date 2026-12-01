import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";

export class CaseReapplyAuthority extends Domain.RequestContext<CaseReapplyAuthority>()(
  "Pourover/Onboarding/CaseReapplyAuthority",
  Schema.Literal("reapply"),
) {}
