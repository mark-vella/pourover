import type { RuntimeContext } from "alchemy";
import type { HttpEffect } from "alchemy/Http";

import * as Cloudflare from "@alchemy.run/cloudflare";

export class AuthBindingProbe extends Cloudflare.Worker<
  AuthBindingProbe,
  { readonly fetch: HttpEffect<RuntimeContext> }
>()("AuthBindingProbe") {}
