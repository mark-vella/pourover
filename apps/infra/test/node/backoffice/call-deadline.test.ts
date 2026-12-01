import * as Array from "effect/Array";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { BackofficeCallDeadline } from "@pourover/backend/backoffice/BackofficeCallDeadline";

// BackofficeGateway waits BackofficeCallDeadline for each call to the auth Worker. Every stage keeps its 10-second
// default, which `apps/backend/test/backoffice/BackofficeAuth.test.ts` holds by behaviour, and only the local test
// fixture `apps/infra/test/local/backoffice/gateway/worker.ts` shortens it. A stage is built from the workspaces' src
// and `apps/infra/alchemy.run.ts`, so this test fails when the default changes or when any of those files but the two
// below names the deadline, which is how one would provide another value. It reads files, not lines. A stage that
// imports the fixture itself fails `apps/infra/test/build/built-workers.test.ts`, today by crashing in its setup rather
// than through its rule against test modules.

const DEFINITION = "apps/backend/src/backoffice/BackofficeCallDeadline.ts";

const READER = "apps/backend/src/backoffice/BackofficeAuth.ts";

const SOURCE = /\.(?:ts|tsx|mts|cts)$/u;

const TEST = /\.(?:test|spec)\.[cm]?tsx?$/u;

// Every source under a workspace's src, tests left out, and the stack entry.
const stageSources = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const workspaces = yield* Effect.forEach(
    ["apps", "packages", "tools"],
    (group) =>
      Effect.map(fs.readDirectory(path.join(root, group)), (names) =>
        Array.map(names, (name) => path.join(group, name, "src")),
      ),
    { concurrency: 1 },
  );

  const sourceDirectories = yield* Effect.filter(Array.flatten(workspaces), (folder) =>
    fs.exists(path.join(root, folder)),
  );

  const files = yield* Effect.forEach(
    sourceDirectories,
    (folder) =>
      Effect.map(fs.readDirectory(path.join(root, folder), { recursive: true }), (names) =>
        Array.map(names, (name) => path.join(folder, name)),
      ),
    { concurrency: 1 },
  );

  return [
    "apps/infra/alchemy.run.ts",
    ...Array.filter(Array.flatten(files), (file) => SOURCE.test(file) && !TEST.test(file)),
  ];
});

describe("BackofficeGateway's call deadline", () => {
  it.effect("is 10 seconds unless something provides another value", () =>
    Effect.gen(function* () {
      const deadline = yield* BackofficeCallDeadline;

      expect(Duration.toMillis(deadline)).toBe(10_000);
    }),
  );

  it.layer(NodeServices.layer)((files) => {
    files.effect("is named in a stage's sources only where it is defined and read", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* path.fromFileUrl(new URL("../../../../../", import.meta.url));
        const sources = yield* stageSources(root);

        const naming = yield* Effect.filter(
          sources,
          (file) =>
            Effect.map(fs.readFileString(path.join(root, file)), (source) =>
              String.includes("BackofficeCallDeadline")(source),
            ),
          { concurrency: 8 },
        );

        expect(Array.sort(naming, String.Order)).toStrictEqual([READER, DEFINITION]);
      }),
    );

    // The reader imports the deadline and reads it, nothing more: the import names it twice, as the binding and in its
    // path, and the read once. Another mention, such as a provide inside BackofficeAuth.layer, would shorten every stage
    // while BackofficeAuth.test.ts, which builds layerWith, passed.
    files.effect("is named by its reader only to import it and read it", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* path.fromFileUrl(new URL("../../../../../", import.meta.url));
        const source = yield* fs.readFileString(path.join(root, READER));

        expect(
          String.split("BackofficeCallDeadline")(source).length - 1,
          `${READER} names BackofficeCallDeadline other than in its import and its one read, which could shorten every stage`,
        ).toBe(3);
      }),
    );
  });
});
