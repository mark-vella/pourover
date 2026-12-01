import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { commonDirectory } from "./Git.ts";
import { ReceiptKey, keyRule } from "./ReceiptKey.ts";

export const FileResult = Schema.Struct({
  file: Schema.String,
  durationMs: Schema.Finite,
  tests: Schema.Int,
});

export type FileResult = typeof FileResult.Type;

// workers is how many test files the suite ran at a time, for a suite the runner gave a width. A receipt written before
// the runner recorded it has none.
export const SuiteResult = Schema.Struct({
  name: Schema.String,
  files: Schema.Array(FileResult),
  workers: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
});

export type SuiteResult = typeof SuiteResult.Type;

// A receipt exists only for a run in which every test of every suite passed, so it has no other outcome.
export const Receipt = Schema.Struct({
  level: Schema.Literal("local"),
  outcome: Schema.Literal("passed"),
  keyRule: Schema.Literal(keyRule),
  key: ReceiptKey,
  commit: Schema.String,
  stage: Schema.String,
  startedAt: Schema.DateTimeUtcFromString,
  finishedAt: Schema.DateTimeUtcFromString,
  suites: Schema.Array(SuiteResult),
});

export type Receipt = typeof Receipt.Type;

export const ReceiptJson = Schema.fromJsonString(Receipt);

const decodeReceipt = Schema.decodeUnknownEffect(ReceiptJson);

// Inside the git directory the clone's worktrees share: every worktree reads it, and no edit in a tree reaches it.
export const receiptDirectory = Effect.fn("Proof.receiptDirectory")(function* ({ root }: { readonly root: string }) {
  const path = yield* Path.Path;
  const common = yield* commonDirectory({ root });

  return path.join(common, "pourover-proof", "local");
});

export const receiptPath = Effect.fn("Proof.receiptPath")(function* ({
  root,
  key,
}: {
  readonly root: string;
  readonly key: ReceiptKey;
}) {
  const path = yield* Path.Path;
  const directory = yield* receiptDirectory({ root });

  return path.join(directory, `${key}.json`);
});

// A missing, unreadable or foreign file is no receipt.
export const readReceipt = Effect.fn("Proof.readReceipt")(function* ({
  file,
  key,
}: {
  readonly file: string;
  readonly key: ReceiptKey;
}) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(file).pipe(Effect.option);

  if (Option.isNone(text)) {
    return Option.none<Receipt>();
  }

  const receipt = yield* decodeReceipt(text.value).pipe(Effect.option);

  return Option.filter(receipt, (found) => found.key === key);
});

export const findReceipt = Effect.fn("Proof.findReceipt")(function* ({
  root,
  key,
}: {
  readonly root: string;
  readonly key: ReceiptKey;
}) {
  const file = yield* receiptPath({ root, key });

  return yield* readReceipt({ file, key });
});
