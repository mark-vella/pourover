import * as Array from "effect/Array";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";

import * as Git from "../src/Git.ts";
import * as LocalRun from "../src/LocalRun.ts";
import * as LocalVerify from "../src/LocalVerify.ts";
import { receiptPath } from "../src/Receipt.ts";
import { keyOf, keyRule } from "../src/ReceiptKey.ts";
import { noPostgres } from "./support/fakePostgres.ts";
import * as GitRepo from "./support/gitRepo.ts";
import { placeReceipt } from "./support/receipts.ts";

const zeros = String.repeat("0", 40);

const sha = (digit: string) => String.repeat(digit, 40);

// A bare repository in a temporary folder, added to root as a remote under name.
const addRemote = Effect.fnUntraced(function* (root: string, name: string) {
  const fs = yield* FileSystem.FileSystem;
  const remote = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-remote-" });

  yield* Git.runGit({ root: remote, args: ["init", "--quiet", "--bare"] });
  yield* Git.runGit({ root, args: ["remote", "add", name, remote] });
});

// A receipt for the commit's own key, as a passing run on it writes.
const receiptFor = Effect.fnUntraced(function* (root: string, commit: string) {
  const key = yield* keyOf({ root, commit });

  yield* placeReceipt({ root, key, commit });
});

// A receipt as a run writes it to disk, with test:local's result given as JSON text.
const writtenReceipt = Effect.fnUntraced(function* (
  root: string,
  input: { readonly commit: string; readonly local: string },
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const key = yield* keyOf({ root, commit: input.commit });
  const file = yield* receiptPath({ root, key });

  const text = `{"level":"local","outcome":"passed","keyRule":"${keyRule}","key":"${key}","commit":"${input.commit}","stage":"test_mark_0a1b2c3d","startedAt":"2026-11-20T08:00:00.000Z","finishedAt":"2026-11-20T08:45:00.000Z","suites":[{"name":"pnpm check","files":[]},${input.local}]}`;

  yield* fs.makeDirectory(path.dirname(file), { recursive: true });
  yield* fs.writeFileString(file, text);
});

const localResult = (workers: string) =>
  `{"name":"@pourover/infra test:local","files":[{"file":"apps/infra/test/local/redelivery.test.ts","durationMs":788000,"tests":11}]${workers}}`;

// Three layers of a stack on main, each changing code, so each has a key of its own.
const threeLayers = Effect.gen(function* () {
  const { root, commit: bottom } = yield* GitRepo.makeRepo({ "src/a.ts": "1\n" });
  const middle = yield* GitRepo.commitFiles(root, { "src/b.ts": "1\n" });
  const top = yield* GitRepo.commitFiles(root, { "src/c.ts": "1\n" });

  return { root, bottom, middle, top };
});

// A suite that always passes, so only the tree decides whether the run writes a receipt.
const passingSuite = {
  name: "passing suite",
  level: "check",
  runtime: "node",
  command: "sh",
  args: ["-c", "exit 0"],
  report: "exit",
  stopWithin: Duration.millis(500),
  requires: [],
  setup: "",
} satisfies LocalRun.Suite;

// The commits a refused push names, or none when verify let every one through.
const missingOf = <R>(
  verify: Effect.Effect<
    ReadonlyArray<LocalVerify.Coverage>,
    LocalVerify.ReceiptMissing | Git.GitCommandFailed | PlatformError.PlatformError,
    R
  >,
) =>
  verify.pipe(
    Effect.as<ReadonlyArray<LocalVerify.MissingReceipt>>([]),
    Effect.catchTag("ReceiptMissing", (error) => Effect.succeed(error.missing)),
  );

// Each pushed commit the gate let through, and the commit whose receipt let it through.
const coveredBy = (coverage: LocalVerify.Coverage) =>
  LocalVerify.Coverage.match(coverage, {
    Own: (entry) => [entry.commit, "Own", entry.commit],
    Descendant: (entry) => [entry.commit, "Descendant", entry.descendant],
  });

describe("pushedRefs", () => {
  it("reads the local and remote sha of each pushed ref and drops deletions and stray lines", () => {
    const input = [
      `refs/heads/a ${sha("a")} refs/heads/a ${zeros}`,
      `(delete) ${zeros} refs/heads/gone ${sha("c")}`,
      `refs/heads/b ${sha("b")} refs/heads/b ${sha("d")}`,
      `refs/heads/a2 ${sha("a")} refs/heads/a2 ${zeros}`,
      "",
      "noise",
    ];

    expect(LocalVerify.pushedRefs(Array.join(input, "\n"))).toEqual({
      commits: [sha("a"), sha("b")],
      held: [sha("c"), sha("d")],
      refs: [
        { commit: sha("a"), ref: "refs/heads/a" },
        { commit: sha("b"), ref: "refs/heads/b" },
        { commit: sha("a"), ref: "refs/heads/a2" },
      ],
    });
  });
});

describe("verifyCommits", () => {
  it.layer(Layer.mergeAll(NodeServices.layer, Digest.layerWebCrypto, SecureRandom.layerWebCrypto, noPostgres))(
    (repo) => {
      repo.effect("names the missing receipt and the commit when no passing run covers it", () =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const { root, commit } = yield* GitRepo.makeRepo({ "src/a.ts": "1\n" });
          const key = yield* keyOf({ root, commit });

          const error = yield* LocalVerify.verifyCommits({
            root,
            commits: [commit],
            remote: "origin",
            held: [],
            refs: [],
          }).pipe(Effect.flip);

          assert(Schema.is(LocalVerify.ReceiptMissing)(error));

          expect(error.missing).toEqual([
            {
              commit,
              key,
              path: path.join(root, ".git", "pourover-proof", "local", `${key}.json`),
              refs: [],
              descendants: [],
            },
          ]);
        }),
      );

      repo.effect("accepts a commit after a passing run, and a later commit that changes only Markdown", () =>
        Effect.gen(function* () {
          const { root, commit } = yield* GitRepo.makeRepo({ "src/a.ts": "1\n", "README.md": "a\n" });
          const key = yield* keyOf({ root, commit });

          yield* placeReceipt({ root, key, commit });

          const docs = yield* GitRepo.commitFiles(root, { "README.md": "b\n", "docs/x.md": "c\n" });

          const checked = yield* LocalVerify.verifyCommits({
            root,
            commits: [commit, docs],
            remote: "origin",
            held: [],
            refs: [],
          });

          expect(Array.map(checked, coveredBy)).toEqual([
            [commit, "Own", commit],
            [docs, "Own", docs],
          ]);
        }),
      );

      repo.effect("accepts a receipt written before suites recorded their width, and one that records it", () =>
        Effect.gen(function* () {
          const { root, commit: before } = yield* GitRepo.makeRepo({ "src/a.ts": "1\n" });
          const after = yield* GitRepo.commitFiles(root, { "src/a.ts": "2\n" });

          yield* writtenReceipt(root, { commit: before, local: localResult("") });
          yield* writtenReceipt(root, { commit: after, local: localResult(`,"workers":2`) });

          const checked = yield* LocalVerify.verifyCommits({
            root,
            commits: [before, after],
            remote: "origin",
            held: [],
            refs: [],
          });

          expect(Array.map(checked, coveredBy)).toEqual([
            [before, "Own", before],
            [after, "Own", after],
          ]);
        }),
      );

      repo.effect("refuses a receipt whose suite ran no file at a time", () =>
        Effect.gen(function* () {
          const { root, commit } = yield* GitRepo.makeRepo({ "src/a.ts": "1\n" });

          yield* writtenReceipt(root, { commit, local: localResult(`,"workers":0`) });

          const missing = yield* missingOf(
            LocalVerify.verifyCommits({ root, commits: [commit], remote: "origin", held: [], refs: [] }),
          );

          expect(Array.map(missing, (found) => found.commit)).toEqual([commit]);
        }),
      );

      repo.effect("refuses a commit that changes code after the passing run", () =>
        Effect.gen(function* () {
          const { root, commit } = yield* GitRepo.makeRepo({ "src/a.ts": "1\n" });
          const key = yield* keyOf({ root, commit });

          yield* placeReceipt({ root, key, commit });

          const code = yield* GitRepo.commitFiles(root, { "src/a.ts": "2\n" });

          const error = yield* LocalVerify.verifyCommits({
            root,
            commits: [code],
            remote: "origin",
            held: [],
            refs: [],
          }).pipe(Effect.flip);

          assert(Schema.is(LocalVerify.ReceiptMissing)(error));

          expect(Array.map(error.missing, (missing) => missing.commit)).toEqual([code]);
        }),
      );

      repo.effect("lets one receipt at the top of a stack cover the layers pushed with it", () =>
        Effect.gen(function* () {
          const { root, bottom, middle, top } = yield* threeLayers;

          yield* receiptFor(root, top);

          const checked = yield* LocalVerify.verifyCommits({
            root,
            commits: [bottom, middle, top],
            remote: "origin",
            held: [],
            refs: [
              { commit: bottom, ref: "refs/heads/bottom" },
              { commit: middle, ref: "refs/heads/middle" },
              { commit: top, ref: "refs/heads/top" },
            ],
          });

          expect(Array.map(checked, coveredBy)).toEqual([
            [bottom, "Descendant", top],
            [middle, "Descendant", top],
            [top, "Own", top],
          ]);
        }),
      );

      repo.effect("refuses the lower layers of a stack pushed without the top whose receipt covers them", () =>
        Effect.gen(function* () {
          const { root, bottom, middle, top } = yield* threeLayers;

          yield* receiptFor(root, top);

          const missing = yield* missingOf(
            LocalVerify.verifyCommits({ root, commits: [bottom, middle], remote: "origin", held: [], refs: [] }),
          );

          expect(Array.map(missing, (entry) => [entry.commit, entry.descendants])).toEqual([
            [bottom, [middle]],
            [middle, []],
          ]);
        }),
      );

      repo.effect("lets no receipt of a commit pushed with it cover a commit that is not its ancestor", () =>
        Effect.gen(function* () {
          const { root, bottom, middle, top } = yield* threeLayers;

          yield* Git.runGit({ root, args: ["switch", "--quiet", "--create", "side", bottom] });

          const side = yield* GitRepo.commitFiles(root, { "src/side.ts": "1\n" });

          yield* receiptFor(root, side);
          yield* receiptFor(root, bottom);

          const missing = yield* missingOf(
            LocalVerify.verifyCommits({
              root,
              commits: [bottom, middle, top, side],
              remote: "origin",
              held: [],
              refs: [],
            }),
          );

          expect(Array.map(missing, (entry) => entry.commit)).toEqual([middle, top]);
        }),
      );

      repo.effect("lets no tip the destination already holds cover a lower layer pushed alone", () =>
        Effect.gen(function* () {
          const { root, bottom, top } = yield* threeLayers;

          yield* receiptFor(root, top);

          const missing = yield* missingOf(
            LocalVerify.verifyCommits({ root, commits: [bottom], remote: "/some/url.git", held: [top], refs: [] }),
          );

          expect(Array.map(missing, (entry) => entry.commit)).toEqual([bottom]);
        }),
      );

      repo.effect("lets a tip the destination already holds cover the stack when the push names it again", () =>
        Effect.gen(function* () {
          const { root, bottom, top } = yield* threeLayers;

          yield* receiptFor(root, top);

          const checked = yield* LocalVerify.verifyCommits({
            root,
            commits: [bottom, top],
            remote: "/some/url.git",
            held: [top],
            refs: [],
          });

          expect(Array.map(checked, coveredBy)).toEqual([[bottom, "Descendant", top]]);
        }),
      );

      repo.effect("lets no stale receipt of the top cover the stack, once the top's tree changed", () =>
        Effect.gen(function* () {
          const { root, bottom, middle, top: before } = yield* threeLayers;

          yield* receiptFor(root, before);
          yield* GitRepo.writeFiles(root, { "src/c.ts": "changed\n" });
          yield* Git.runGit({ root, args: ["commit", "--quiet", "--all", "--amend", "--no-edit"] });

          const top = yield* Git.gitLine({ root, args: ["rev-parse", "HEAD"] });

          const missing = yield* missingOf(
            LocalVerify.verifyCommits({ root, commits: [bottom, middle, top], remote: "origin", held: [], refs: [] }),
          );

          expect(Array.map(missing, (entry) => entry.commit)).toEqual([bottom, middle, top]);
        }),
      );

      repo.effect("lets no run on a dirty top cover the stack, because it writes no receipt", () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const { root, bottom, middle, top } = yield* threeLayers;
          const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-lock-" });

          yield* GitRepo.writeFiles(root, { "src/c.ts": "edited, not committed\n" });

          const run = yield* LocalRun.runLocal({
            root,
            suites: [passingSuite],
            lockFile: path.join(state, "heavy-run.lock"),
            timings: { staleAfter: Duration.seconds(30), poll: Duration.millis(100) },
            record: false,
          }).pipe(Effect.scoped, Effect.flip);

          const missing = yield* missingOf(
            LocalVerify.verifyCommits({ root, commits: [bottom, middle, top], remote: "origin", held: [], refs: [] }),
          );

          expect({
            run: Schema.is(LocalRun.DirtyTree)(run),
            missing: Array.map(missing, (entry) => entry.commit),
          }).toEqual({
            run: true,
            missing: [bottom, middle, top],
          });
        }),
      );

      repo.effect("skips a commit the destination remote already holds", () =>
        Effect.gen(function* () {
          const { root, commit } = yield* GitRepo.makeRepo({ "src/a.ts": "1\n" });

          yield* addRemote(root, "origin");
          yield* Git.runGit({ root, args: ["push", "--quiet", "origin", "main"] });

          const checked = yield* LocalVerify.verifyCommits({
            root,
            commits: [commit],
            remote: "origin",
            held: [],
            refs: [],
          });

          expect(Array.map(checked, coveredBy)).toEqual([]);
        }),
      );

      repo.effect("skips a commit the pushed-over ref already holds, by the sha git sends", () =>
        Effect.gen(function* () {
          const { root, commit } = yield* GitRepo.makeRepo({ "src/a.ts": "1\n" });

          const checked = yield* LocalVerify.verifyCommits({
            root,
            commits: [commit],
            remote: "/some/url.git",
            held: [commit],
            refs: [],
          });

          expect(Array.map(checked, coveredBy)).toEqual([]);
        }),
      );

      repo.effect(
        "checks a lower commit pushed as its own ref after the destination received the commit above it",
        () =>
          Effect.gen(function* () {
            const { root, commit: lower } = yield* GitRepo.makeRepo({ "src/a.ts": "1\n" });
            const upper = yield* GitRepo.commitFiles(root, { "src/a.ts": "2\n" });
            const key = yield* keyOf({ root, commit: upper });

            yield* placeReceipt({ root, key, commit: upper });
            yield* addRemote(root, "origin");
            yield* Git.runGit({ root, args: ["push", "--quiet", "origin", "main"] });

            const error = yield* LocalVerify.verifyCommits({
              root,
              commits: [lower],
              remote: "origin",
              held: [],
              refs: [],
            }).pipe(Effect.flip);

            assert(Schema.is(LocalVerify.ReceiptMissing)(error));

            expect(Array.map(error.missing, (missing) => missing.commit)).toEqual([lower]);
          }),
      );

      repo.effect("checks a ref forced back to a commit below the one the destination holds", () =>
        Effect.gen(function* () {
          const { root, commit: lower } = yield* GitRepo.makeRepo({ "src/a.ts": "1\n" });
          const upper = yield* GitRepo.commitFiles(root, { "src/a.ts": "2\n" });

          const error = yield* LocalVerify.verifyCommits({
            root,
            commits: [lower],
            remote: "/some/url.git",
            held: [upper],
            refs: [],
          }).pipe(Effect.flip);

          assert(Schema.is(LocalVerify.ReceiptMissing)(error));

          expect(Array.map(error.missing, (missing) => missing.commit)).toEqual([lower]);
        }),
      );

      repo.effect("checks a commit that only another remote holds", () =>
        Effect.gen(function* () {
          const { root, commit } = yield* GitRepo.makeRepo({ "src/a.ts": "1\n" });

          yield* addRemote(root, "origin");
          yield* addRemote(root, "elsewhere");
          yield* Git.runGit({ root, args: ["push", "--quiet", "elsewhere", "main"] });

          const toOrigin = yield* LocalVerify.verifyCommits({
            root,
            commits: [commit],
            remote: "origin",
            held: [],
            refs: [],
          }).pipe(Effect.flip);

          const toUrl = yield* LocalVerify.verifyCommits({
            root,
            commits: [commit],
            remote: "/some/url.git",
            held: [],
            refs: [],
          }).pipe(Effect.flip);

          expect([
            Schema.is(LocalVerify.ReceiptMissing)(toOrigin),
            Schema.is(LocalVerify.ReceiptMissing)(toUrl),
          ]).toEqual([true, true]);
        }),
      );

      repo.effect("keys the commit git pushes, not the one a refs/replace ref stands in for it", () =>
        Effect.gen(function* () {
          const { root, commit: failing } = yield* GitRepo.makeRepo({ "src/a.ts": "1\n" });
          const passing = yield* GitRepo.commitFiles(root, { "src/a.ts": "2\n" });
          const key = yield* keyOf({ root, commit: passing });

          yield* placeReceipt({ root, key, commit: passing });
          yield* Git.runGit({ root, args: ["replace", failing, passing] });

          const error = yield* LocalVerify.verifyCommits({
            root,
            commits: [failing],
            remote: "origin",
            held: [],
            refs: [],
          }).pipe(Effect.flip);

          assert(Schema.is(LocalVerify.ReceiptMissing)(error));

          expect(Array.map(error.missing, (missing) => missing.commit)).toEqual([failing]);
        }),
      );

      repo.effect("names the destination ref of a commit that has no receipt", () =>
        Effect.gen(function* () {
          const { root, commit } = yield* GitRepo.makeRepo({ "src/a.ts": "1\n" });

          const error = yield* LocalVerify.verifyCommits({
            root,
            commits: [commit],
            remote: "origin",
            held: [],
            refs: [{ commit, ref: "refs/notes/commits" }],
          }).pipe(Effect.flip);

          assert(Schema.is(LocalVerify.ReceiptMissing)(error));

          expect(Array.map(error.missing, (missing) => missing.refs)).toEqual([["refs/notes/commits"]]);
        }),
      );

      repo.effect("ignores a receipt file whose content names another key", () =>
        Effect.gen(function* () {
          const { root, commit } = yield* GitRepo.makeRepo({ "src/a.ts": "1\n" });
          const key = yield* keyOf({ root, commit });
          const other = yield* GitRepo.commitFiles(root, { "src/a.ts": "2\n" });
          const otherKey = yield* keyOf({ root, commit: other });

          yield* placeReceipt({ root, key: otherKey, named: key });

          const error = yield* LocalVerify.verifyCommits({
            root,
            commits: [commit],
            remote: "origin",
            held: [],
            refs: [],
          }).pipe(Effect.flip);

          assert(Schema.is(LocalVerify.ReceiptMissing)(error));

          expect(Array.map(error.missing, (missing) => missing.commit)).toEqual([commit]);
        }),
      );
    },
  );
});
