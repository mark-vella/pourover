import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { githubResources } from "../support/githubResources.ts";

/** A resource constructor yielded with a string id, such as `yield* Cloudflare.R2.Bucket("Demos", {`. */
const yieldedConstructor = /yield\*\s+([A-Z][A-Za-z0-9]*(?:\.[A-Z][A-Za-z0-9]*)+)\(\s*"/gu;

// `src/github.ts` is read as text, not compiled, because its program resolves the profile's Cloudflare login before it
// declares anything (`src/github.ts:33-40`), and a test reads no credential. The pr-media cut deletes this file with
// `src/github.ts`.
describe("the types the census lists", () => {
  it.layer(NodeServices.layer)((node) => {
    // A syntax match on the text: a resource declared through a helper, or a constructor not yielded with a string id
    // on the spot, is not seen.
    node.effect("src/github.ts calls no constructor this list lacks", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const file = yield* path.fromFileUrl(new URL("../../src/github.ts", import.meta.url));
        const text = yield* fs.readFileString(file);

        const called = Function.pipe(
          Array.fromIterable(String.matchAll(yieldedConstructor)(text)),
          Array.flatMap(([, constructor]) => Array.fromNullishOr(constructor)),
          Array.dedupe,
          Array.sort(Order.String),
        );

        expect(called).toStrictEqual(Array.sort(Record.keys(githubResources), Order.String));
      }),
    );
  });
});
