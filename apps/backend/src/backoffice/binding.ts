import type { RuntimeContext } from "alchemy";
import type { HttpEffect } from "alchemy/Http";

import * as Cloudflare from "@alchemy.run/cloudflare";

export class BackofficeGateway extends Cloudflare.Worker<
  BackofficeGateway,
  { readonly fetch: HttpEffect<RuntimeContext | Cloudflare.Workers.WorkerEnvironment> }
>()("BackofficeGateway") {}
