import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { runGit } from "../src/Git.ts";

const entriesOf = (output: string) => Array.filter(String.split(output, "\0"), String.isNonEmpty);

const repositoryRoot = Effect.gen(function* () {
  const path = yield* Path.Path;

  return yield* path.fromFileUrl(new URL("../../../", import.meta.url));
});

// Each skill lives once in .agents/skills, and .claude/skills, where Claude Code looks for them, links to it. Only
// tracked paths count, so a personal skill kept untracked in either folder does not fail the check.
const trackedSkills = Effect.gen(function* () {
  const root = yield* repositoryRoot;
  const sources = yield* runGit({ root, args: ["ls-files", "-z", "--", ".agents/skills"] });
  const links = yield* runGit({ root, args: ["ls-files", "-z", "--stage", "--", ".claude/skills"] });

  const sourceNames = Function.pipe(
    entriesOf(sources),
    Array.map((source) => Array.getUnsafe(String.split(source, "/"), 2)),
    Array.dedupe,
    Array.sort(Order.String),
  );

  // `--stage` prints `<mode> <object> <stage>\t<path>`; a symbolic link has mode 120000.
  const linkEntries = Array.map(entriesOf(links), (entry) => {
    const [stage, linkPath = ""] = String.split(entry, "\t");

    return [linkPath, Array.getUnsafe(String.split(stage, " "), 0)] as const;
  });

  return { root, sourceNames, linkEntries };
});

// The front door a reader starts from: the vision, and Pourover's own skills for the tasks done most often. Deleting
// one, untracking it or emptying it fails the check. Only a missing file reads as holding no text; any other read
// failure fails the test with its cause.
const frontDoor = [
  "VISION.md",
  ...Array.map(
    ["proving-loop", "bump-a-pin", "add-a-domain-block", "change-a-stored-contract", "add-a-www-app"],
    (name) => `.agents/skills/${name}/SKILL.md`,
  ),
];

describe("agent skills", () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })((live) => {
    live.effect("links every tracked skill in .agents/skills from .claude/skills, and tracks nothing else there", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, sourceNames, linkEntries } = yield* trackedSkills;

        const targets = yield* Effect.forEach(
          sourceNames,
          (name) =>
            fs
              .readLink(path.join(root, ".claude", "skills", name))
              .pipe(Effect.map((target) => [name, target] as const)),
          { concurrency: 1 },
        );

        expect(sourceNames).toContain("proving-loop");
        expect(linkEntries).toEqual(Array.map(sourceNames, (name) => [`.claude/skills/${name}`, "120000"] as const));
        expect(targets).toEqual(Array.map(sourceNames, (name) => [name, `../../.agents/skills/${name}`] as const));
      }),
    );

    live.effect("reaches each tracked skill's SKILL.md through its link, named as its folder", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, sourceNames } = yield* trackedSkills;

        const names = yield* Effect.forEach(
          sourceNames,
          (name) =>
            fs
              .readFileString(path.join(root, ".claude", "skills", name, "SKILL.md"))
              .pipe(Effect.map((text) => [name, /^name: (\S+)$/m.exec(text)?.[1]] as const)),
          { concurrency: 1 },
        );

        expect(names).toEqual(Array.map(sourceNames, (name) => [name, name] as const));
      }),
    );

    live.effect("keeps VISION.md and Pourover's five skills tracked and holding text", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* repositoryRoot;
        const listed = yield* runGit({ root, args: ["ls-files", "-z", "--", ...frontDoor] });
        const tracked = entriesOf(listed);

        const files = yield* Effect.forEach(
          frontDoor,
          (file) =>
            fs.readFileString(path.join(root, file)).pipe(
              Effect.map((text) => String.isNonEmpty(String.trim(text))),
              Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(false)),
              Effect.map((holdsText) => ({ file, tracked: Array.contains(tracked, file), holdsText })),
            ),
          { concurrency: 1 },
        );

        expect(files).toEqual(Array.map(frontDoor, (file) => ({ file, tracked: true, holdsText: true })));
      }),
    );
  });
});
