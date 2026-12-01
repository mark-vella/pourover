import * as Array from "effect/Array";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { check, describe, listTracked, skipKinds } from "./Citations.ts";

class CitationsBroken extends Schema.TaggedError<CitationsBroken, { readonly brand: unique symbol }>()(
  "CitationsBroken",
  {
    count: Schema.Int,
  },
) {
  override get message() {
    return `${this.count} citation(s) name no file, name several, or cite lines their file does not hold`;
  }
}

// Pourover's own Markdown: not a vendored repository, the vendored skill, or a link to a vendored file.
const isOwnDocument = ({ link, file }: { readonly link: boolean; readonly file: string }) =>
  !link && String.endsWith(".md")(file) && !String.startsWith("repos/")(file) && !String.startsWith(".agents/")(file);

const main = Effect.gen(function* () {
  const path = yield* Path.Path;

  // This module is `tools/citations/src/main.ts`, so the checkout is three folders up, wherever the process started.
  const root = yield* path.fromFileUrl(new URL("../../../", import.meta.url));
  const entries = yield* listTracked(root);

  const tracked = Array.map(entries, ({ file }) => file);
  const documents = Array.map(Array.filter(entries, isOwnDocument), ({ file }) => file);

  const { findings, read, skipped } = yield* check({ root, tracked }, documents);

  yield* Effect.forEach(findings, (finding) => Console.error(describe(finding)), { concurrency: 1 });

  const skips = Array.join(
    Array.map(skipKinds, (kind) => `${skipped[kind]} ${kind}`),
    ", ",
  );

  yield* Console.log(`citations: ${Array.length(documents)} documents, ${read} citations read, skipped ${skips}`);

  return yield* Array.isReadonlyArrayNonEmpty(findings)
    ? CitationsBroken.make({ count: Array.length(findings) })
    : Effect.void;
});

// A failure prints its message and exits 1, without the stack trace runMain's own report would add.
main.pipe(
  Effect.tapError((error) => Console.error(`citations: ${error.message}`)),
  Effect.tapDefect((defect) => Console.error(defect)),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain({ disableErrorReporting: true }),
);
