import { PROBE_HEADER } from "./probeHeader.ts";

// A Website Worker that answers every request it receives itself, so an answer that carries the asset layer's
// headers instead of this marker was served without running the Worker.
// @public -- `builtWebsite` serves this module as the Worker entry (`main`), by path.
export default {
  fetch: (): Response => new Response("worker", { headers: { [PROBE_HEADER]: "worker" } }),
};
