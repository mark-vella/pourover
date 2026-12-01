import * as Array from "effect/Array";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { runGit } from "./Git.ts";

export const keyRule = "tree-without-markdown/v1";

export const ReceiptKey = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)).pipe(Schema.brand("ReceiptKey"));

export type ReceiptKey = typeof ReceiptKey.Type;

// No test reads Markdown, so a change to Markdown alone keeps the key and its receipt.
const isInert = (file: string) => String.startsWith("docs/")(file) || String.endsWith(".md")(file);

const pathOf = (entry: string) =>
  Option.match(String.indexOf("\t")(entry), {
    onNone: () => entry,
    onSome: (tab) => String.slice(tab + 1)(entry),
  });

// Every tracked path of the commit with its mode and blob id, Markdown and docs/ left out.
export const keyOf = Effect.fn("Proof.keyOf")(function* ({
  root,
  commit,
}: {
  readonly root: string;
  readonly commit: string;
}) {
  const digest = yield* Digest.Digest;
  const listing = yield* runGit({ root, args: ["ls-tree", "-r", "-z", "--full-tree", commit] });

  const kept = Function.pipe(
    String.split("\0")(listing),
    Array.filter((entry) => entry !== "" && !isInert(pathOf(entry))),
  );

  const text = Array.join([keyRule, ...kept], "\n");
  const hex = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(text));

  return ReceiptKey.make(hex);
});
