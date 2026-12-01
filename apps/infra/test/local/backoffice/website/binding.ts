import type { RuntimeContext } from "alchemy";
import type { HttpEffect } from "alchemy/Http";

import * as Cloudflare from "@alchemy.run/cloudflare";

export class BackofficeWebsiteFixture extends Cloudflare.Worker<
  BackofficeWebsiteFixture,
  { readonly fetch: HttpEffect<RuntimeContext> }
>()("BackofficeWebsiteFixture") {}
