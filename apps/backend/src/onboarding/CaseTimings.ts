import * as Context from "effect/Context";
import * as Layer from "effect/Layer";

import { type AccountCaseTimings, accountCaseTimings } from "@pourover/onboarding/Client/AccountCase";

export class CaseTimings extends Context.Service<CaseTimings, AccountCaseTimings>()(
  "@pourover/backend/onboarding/CaseTimings",
) {
  static readonly layer = Layer.succeed(this, accountCaseTimings);
}
