import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Jsonc from "effect/encoding/Jsonc";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

// `pourover-effect-runtime/sanctioned-run-sites` lets only the files in its `allowed` option run an Effect outside
// tests. AGENTS.md's departure "Effects run from Better Auth and Vitest callbacks" is where each one is justified, so
// the option must name exactly the source files that bullet names.

const DEPARTURE = "- **Effects run from Better Auth and Vitest callbacks.**";

const RootConfig = Schema.Struct({
  rules: Schema.Struct({
    "pourover-effect-runtime/sanctioned-run-sites": Schema.Tuple([
      Schema.String,
      Schema.Struct({ allowed: Schema.Array(Schema.String) }),
    ]),
  }),
});

// The bullet runs from its bold title to the next line that starts a sibling or a parent bullet.
const departureOf = (agents: string): Option.Option<string> =>
  Option.map(String.indexOf(DEPARTURE)(agents), (start) => {
    const rest = String.slice(start + DEPARTURE.length)(agents);

    const end = Function.pipe(
      String.match(/\n\s*- \*\*/u)(rest),
      Option.flatMap((match) => Option.fromUndefinedOr(match.index)),
      Option.getOrElse(() => rest.length),
    );

    return String.slice(0, end)(rest);
  });

// The bullet also names the tests that pin each site; only a path under a workspace's `src` is a site.
const sourceFilesOf = (bullet: string): ReadonlyArray<string> =>
  Function.pipe(
    Array.fromIterable(String.matchAll(/`((?:apps|packages|tools)\/[^`\s]+\/src\/[^`\s]+\.ts)`/gu)(bullet)),
    Array.map((match) => Option.fromUndefinedOr(match[1])),
    Array.getSomes,
    Array.dedupe,
    Array.sort(Order.String),
  );

describe("the sanctioned run sites", () => {
  it.layer(NodeServices.layer)((files) => {
    files.effect("are the source files AGENTS.md's departure names, and nothing else", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* path.fromFileUrl(new URL("../../../", import.meta.url));

        const agents = yield* fs.readFileString(path.join(root, "AGENTS.md"));
        const bullet = departureOf(agents);

        expect(Option.isSome(bullet)).toBe(true);

        const named = sourceFilesOf(Option.getOrElse(bullet, () => ""));

        const text = yield* fs.readFileString(path.join(root, ".oxlintrc.json"));
        const parsed = yield* Effect.fromResult(Jsonc.parse(text));
        const config = yield* Schema.decodeUnknownEffect(RootConfig)(parsed);
        const [, { allowed }] = config.rules["pourover-effect-runtime/sanctioned-run-sites"];

        expect(Array.sort(allowed, Order.String)).toEqual(named);
        expect(named).not.toEqual([]);
      }),
    );
  });
});
