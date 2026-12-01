import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { ReceiptJson, receiptPath } from "../../src/Receipt.ts";
import { type ReceiptKey, keyRule } from "../../src/ReceiptKey.ts";

const encode = Schema.encodeEffect(ReceiptJson);

// Stands in for a passing run, so verify can be tested without running suites.
export const placeReceipt = Effect.fnUntraced(function* ({
  root,
  key,
  named = key,
  commit = String.repeat(40)("0"),
}: {
  readonly root: string;
  readonly key: ReceiptKey;
  readonly named?: ReceiptKey;
  readonly commit?: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = yield* receiptPath({ root, key: named });
  const now = yield* DateTime.now;

  const text = yield* encode({
    level: "local",
    outcome: "passed",
    keyRule,
    key,
    commit,
    stage: "test_fixture",
    startedAt: now,
    finishedAt: now,
    suites: [],
  });

  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* fs.writeFileString(file, text);
});
