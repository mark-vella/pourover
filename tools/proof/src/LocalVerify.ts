import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { gitLine, runGit } from "./Git.ts";
import { readReceipt, receiptPath } from "./Receipt.ts";
import { keyOf } from "./ReceiptKey.ts";

// refs are the destination refs the push names for the commit, empty when HEAD is checked. descendants are the commits
// that could have covered it, the pushed descendants, none of which has a receipt of its own.
export const MissingReceipt = Schema.Struct({
  commit: Schema.String,
  key: Schema.String,
  path: Schema.String,
  refs: Schema.Array(Schema.String),
  descendants: Schema.Array(Schema.String),
});

export type MissingReceipt = typeof MissingReceipt.Type;

export class ReceiptMissing extends Schema.TaggedError<ReceiptMissing, { readonly brand: unique symbol }>()(
  "ReceiptMissing",
  {
    missing: Schema.Array(MissingReceipt),
  },
) {}

// The receipt that lets a checked commit through: its own, or the own receipt of a descendant pushed in the same push.
// A commit covered by a descendant never ran alone.
export const Coverage = Schema.TaggedUnion({
  Own: { commit: Schema.String, refs: Schema.Array(Schema.String), key: Schema.String },
  Descendant: {
    commit: Schema.String,
    refs: Schema.Array(Schema.String),
    descendant: Schema.String,
    descendantRefs: Schema.Array(Schema.String),
    key: Schema.String,
  },
});

export type Coverage = typeof Coverage.Type;

const deletion = /^0+$/;

const at = (fields: ReadonlyArray<string>, index: number) => Option.getOrElse(Array.get(fields, index), () => "");

const shaAt = (fields: ReadonlyArray<string>, index: number) =>
  Option.filter(Array.get(fields, index), (sha) => sha !== "" && !deletion.test(sha));

export type PushedRef = { readonly commit: string; readonly ref: string };

// git's pre-push input: one "<local ref> <local sha> <remote ref> <remote sha>" line per ref it pushes. A pushed commit
// is the local sha of a ref that is not deleted; a held commit is the remote's current sha of a ref it already has.
export const pushedRefs = (input: string) => {
  const lines = Function.pipe(
    String.split("\n")(input),
    Array.map((line) => String.split(" ")(String.trim(line))),
    Array.filter((fields) => fields.length === 4),
  );

  const refs = Array.getSomes(
    Array.map(lines, (fields) => Option.map(shaAt(fields, 1), (commit): PushedRef => ({ commit, ref: at(fields, 2) }))),
  );

  return {
    commits: Array.dedupe(Array.map(refs, ({ commit }) => commit)),
    held: Array.dedupe(Array.getSomes(Array.map(lines, (fields) => shaAt(fields, 3)))),
    refs,
  };
};

const peeledName = "%(if)%(*objectname)%(then)%(*objectname)%(else)%(objectname)%(end)";

const peeled = (root: string, object: string) =>
  gitLine({ root, args: ["rev-parse", "--verify", "--quiet", `${object}^{commit}`] }).pipe(
    Effect.asSome,
    Effect.catchTag("GitCommandFailed", () => Effect.succeed(Option.none<string>())),
  );

// The tips the destination already has: its remote-tracking refs, when it is a configured remote, and the remote shas
// git sent. Only a tip is exempt. An ancestor of one is not, because a lower layer pushed after its upper layer is what
// its own pull request merges, and no run covered it. A commit any other remote holds is not exempt either.
const destinationTips = Effect.fnUntraced(function* ({
  root,
  remote,
  held,
}: {
  readonly root: string;
  readonly remote: string;
  readonly held: ReadonlyArray<string>;
}) {
  const remotes = yield* gitLine({ root, args: ["remote"] });
  const configured = Array.contains(String.split("\n")(remotes), remote);

  // A tag fetched into a remote-tracking ref is read as the object it tags.
  const tracking = yield* configured
    ? gitLine({ root, args: ["for-each-ref", `--format=${peeledName}`, `refs/remotes/${remote}/`] })
    : Effect.succeed("");

  const sent = yield* Effect.forEach(held, (object) => peeled(root, object), { concurrency: 1 });

  const tips = Array.appendAll(
    Array.filter(String.split("\n")(tracking), (line) => line !== ""),
    Array.getSomes(sent),
  );

  return Array.dedupe(tips);
});

// Whether ancestor is reachable from descendant through parents. git exits 1 for no, and with another code when it
// fails.
const isAncestor = (root: string, ancestor: string, descendant: string) =>
  runGit({ root, args: ["merge-base", "--is-ancestor", ancestor, descendant] }).pipe(
    Effect.as(true),
    Effect.catchTag("GitCommandFailed", (error) => (error.exitCode === 1 ? Effect.succeed(false) : Effect.fail(error))),
  );

// Every pushed ref needs a receipt: its commit's own, or the own receipt of a descendant another ref of the same push
// points at. So a stack pushed whole is proven at its top, and a lower layer only as part of the stack above it. A
// destination tip not pushed in this push covers nothing below it: its remote-tracking ref can be stale, such as a
// merged top branch deleted on the destination and not pruned here, and then the lower layer would merge alone. One
// this push names again covers with its own receipt, as any pushed commit does.
export const verifyCommits = Effect.fn("Proof.verifyCommits")(function* ({
  root,
  commits,
  remote,
  held,
  refs,
}: {
  readonly root: string;
  readonly commits: ReadonlyArray<string>;
  readonly remote: string;
  readonly held: ReadonlyArray<string>;
  readonly refs: ReadonlyArray<PushedRef>;
}) {
  const resolved = yield* Effect.forEach(
    commits,
    (object) =>
      Effect.map(gitLine({ root, args: ["rev-parse", `${object}^{commit}`] }), (commit) => ({ object, commit })),
    { concurrency: 1 },
  );

  const tips = yield* destinationTips({ root, remote, held });
  const pushed = Array.dedupe(Array.map(resolved, ({ commit }) => commit));
  const checked = Array.filter(pushed, (commit) => !Array.contains(tips, commit));

  // The destination refs that name a commit, through any object the push sent for it, such as an annotated tag.
  const refsOf = (commit: string) =>
    Array.map(
      Array.filter(refs, (pushedRef) =>
        Array.some(resolved, (entry) => entry.commit === commit && entry.object === pushedRef.commit),
      ),
      ({ ref }) => ref,
    );

  // Each pushed commit, with its own receipt's key and whether it has one, read once.
  const candidates = yield* Effect.forEach(
    pushed,
    (commit) =>
      Effect.gen(function* () {
        const key = yield* keyOf({ root, commit });
        const path = yield* receiptPath({ root, key });
        const receipt = yield* readReceipt({ file: path, key });

        return { commit, key, path, proven: Option.isSome(receipt) };
      }),
    { concurrency: 1 },
  );

  const found = yield* Effect.forEach(
    Array.filter(candidates, (candidate) => Array.contains(checked, candidate.commit)),
    (own) =>
      Effect.gen(function* () {
        const { commit } = own;

        if (own.proven) {
          return Result.succeed<Coverage>(Coverage.cases.Own.make({ commit, refs: refsOf(commit), key: own.key }));
        }

        const descendants = yield* Effect.filter(
          Array.filter(candidates, (candidate) => candidate.commit !== commit),
          (candidate) => isAncestor(root, commit, candidate.commit),
          { concurrency: 1 },
        );

        return Option.match(
          Array.findFirst(descendants, (descendant) => descendant.proven),
          {
            onNone: (): Result.Result<Coverage, MissingReceipt> =>
              Result.fail({
                commit,
                key: own.key,
                path: own.path,
                refs: refsOf(commit),
                descendants: Array.map(descendants, (descendant) => descendant.commit),
              } satisfies MissingReceipt),
            onSome: (descendant): Result.Result<Coverage, MissingReceipt> =>
              Result.succeed(
                Coverage.cases.Descendant.make({
                  commit,
                  refs: refsOf(commit),
                  descendant: descendant.commit,
                  descendantRefs: refsOf(descendant.commit),
                  key: descendant.key,
                }),
              ),
          },
        );
      }),
    { concurrency: 1 },
  );

  const [covered, missing] = Array.separate(found);

  if (Array.isReadonlyArrayNonEmpty(missing)) {
    return yield* ReceiptMissing.make({ missing });
  }

  return covered;
});
