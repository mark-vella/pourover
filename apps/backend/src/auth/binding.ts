import type { RuntimeContext } from "alchemy";
import type { HttpEffect } from "alchemy/Http";

import * as Cloudflare from "@alchemy.run/cloudflare";

import type { CloudflareNativeRpcHandler } from "../rpc/CloudflareNativeRpcHandler.ts";

export class AuthWorker extends Cloudflare.Worker<
  AuthWorker,
  {
    readonly fetch: HttpEffect<RuntimeContext>;
    readonly call: CloudflareNativeRpcHandler;
  }
>()("Auth") {}
