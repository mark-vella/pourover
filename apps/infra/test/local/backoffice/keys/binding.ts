import type { RuntimeContext } from "alchemy";
import type { HttpEffect } from "alchemy/Http";

import * as Cloudflare from "@alchemy.run/cloudflare";

export class AccessKeyFixture extends Cloudflare.Worker<
  AccessKeyFixture,
  { readonly fetch: HttpEffect<RuntimeContext> }
>()("AccessKeyFixture") {}
