import * as Cloudflare from "@alchemy.run/cloudflare";

import { recordingAuthMail } from "../MailRecorder.ts";
import { composeAuthWorker, runtimeAuthHyperdrive } from "../worker.ts";

export const RecordingAuthWorker = composeAuthWorker(
  import.meta.url,
  recordingAuthMail,
  Cloudflare.KV.WriteNamespaceBinding,
);

// @public -- Alchemy's generated Worker entry imports this module's default export.
export default RecordingAuthWorker(runtimeAuthHyperdrive);
