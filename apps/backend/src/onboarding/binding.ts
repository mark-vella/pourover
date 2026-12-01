import type { RuntimeContext } from "alchemy";
import type { HttpEffect } from "alchemy/Http";

import * as Cloudflare from "@alchemy.run/cloudflare";

export class OnboardingWorker extends Cloudflare.Worker<
  OnboardingWorker,
  { readonly fetch: HttpEffect<RuntimeContext> }
>()("Onboarding") {}
