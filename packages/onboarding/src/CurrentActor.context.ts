import * as Domain from "@alchemy.run/domain";

import { Actor } from "@pourover/auth/Identity";

export class CurrentActor extends Domain.RequestContext<CurrentActor>()("Pourover/Onboarding/CurrentActor", Actor) {}
