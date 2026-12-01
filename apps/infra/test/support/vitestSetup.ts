import * as String from "effect/String";

import { preloadOption, refuseNetwork } from "./refuseNetwork.ts";

// Runs before every test file of every apps/infra script. The `test` script, which `pnpm check` runs, sets
// REFUSE_NETWORK=1, so each file it collects, whatever its folder, refuses the network in its own process and hands the
// refusal to each Node process it starts. A credential that reaches the task, such as one in apps/infra/.env, then
// authenticates nowhere. The other scripts' files deploy, set no marker and keep the network.
//
// Nothing is put back, so the guard does not rely on Vitest's isolation: every file a test process runs, one per
// process or many, comes from the one script that set the marker, so each keeps the refusal for the process's life.
// oxlint-disable-next-line effecttsgo/process-env -- the marker is the script's own setting, read before any Effect runs.
if (process.env["REFUSE_NETWORK"] === "1") {
  refuseNetwork();

  const preload = preloadOption(new URL("networkPreload.ts", import.meta.url));
  // oxlint-disable-next-line effecttsgo/process-env -- a child Node process reads its preloads from NODE_OPTIONS, which Effect's Config cannot write.
  const options = process.env["NODE_OPTIONS"] ?? "";

  if (!String.includes(preload)(options)) {
    // oxlint-disable-next-line effecttsgo/process-env -- as above.
    process.env["NODE_OPTIONS"] = options === "" ? preload : `${options} ${preload}`;
  }
}
