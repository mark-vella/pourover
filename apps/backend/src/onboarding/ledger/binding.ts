import * as Cloudflare from "@alchemy.run/cloudflare";

import type { CloudflareNativeRpcHandler } from "../../rpc/CloudflareNativeRpcHandler.ts";

export class CaseErasureLedgerObject extends Cloudflare.DurableObject<
  CaseErasureLedgerObject,
  { readonly call: CloudflareNativeRpcHandler }
>()("CaseErasureLedger") {}
