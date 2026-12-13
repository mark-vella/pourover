import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { listTracked } from "../src/Citations.ts";

// Terms that must keep a `### <term>` entry in docs/GLOSSARY.md, matched without regard to case, with at least one line
// of text under the heading. The list guards against an entry deleted, renamed or emptied; it cannot find a new word
// that has no entry, so a new term joins it by hand. Any text counts, a bare cross-reference included.
const requiredTerms = [
  "model",
  "aggregate",
  "exclusive section",
  "command",
  "command id",
  "event",
  "seq",
  "version",
  "policy",
  "External System",
  "View",
  "checkpoint",
  "Story",
  "receipt",
  "delivery",
  "outbox",
  "inbox",
  "drain",
  "lease",
  "kick",
  "backstop",
  "arming",
  "backfill",
  "tombstone",
  "stage",
  "test stack",
  "workerd",
  "gateway",
  "entry",
  "binding",
  "composition",
  "jurisdiction",
  "workflow",
  "canary",
  "Block",
  "component",
  "Scene",
  "Play",
  "owner",
  "actor",
  "account write key",
  "maintenance ingress",
  "generation",
  "churn",
  "attempt",
  "case",
  "erase",
  "erasure ledger",
  "reapply",
  "reader release",
  "writer release",
  "rollback floor",
  "gate",
  "key",
  "census",
  "cut",
  "measured",
  "traced",
  "inferred",
] as const;

// A Markdown link's target, without its `#section`.
const LINK = /\]\((?<target>[^)#\s]+)(?:#[^)]*)?\)/g;

const ENTRY = /^### (?<term>.+)$/;

// A fenced code block or an HTML comment, through its close or the end of the file. A reader sees no link or heading
// inside one, so neither counts. Indented code blocks and inline code are not stripped, so a link there still counts.
const HIDDEN =
  /^ {0,3}(?<fence>`{3,}|~{3,}).*$[\s\S]*?(?:^ {0,3}\k<fence>[`~]*[ \t]*$|(?![\s\S]))|<!--[\s\S]*?(?:-->|(?![\s\S]))/gm;

const visible = String.replace(HIDDEN, "");

const targetsOf = (text: string) =>
  Array.getSomes(
    Array.map(Array.fromIterable(String.matchAll(LINK)(visible(text))), ({ groups }) =>
      Option.fromNullishOr(groups?.target),
    ),
  );

const isHeading = String.startsWith("#");

// Each `### <term>` heading, lowercased, and whether a line of text follows it before the next heading. Fenced blocks
// are stripped first, so an entry whose only body is a fenced block reads as empty.
const entriesOf = (text: string) => {
  const lines = String.split(visible(text), "\n");

  return Array.getSomes(
    Array.map(lines, (line, index) =>
      Option.map(
        Option.flatMap(String.match(ENTRY)(line), ({ groups }) => Option.fromNullishOr(groups?.term)),
        (term) => ({
          term: String.toLowerCase(term),
          hasText: Function.pipe(
            lines,
            Array.drop(index + 1),
            Array.takeWhile((next) => !isHeading(next)),
            Array.some((next) => String.isNonEmpty(String.trim(next))),
          ),
        }),
      ),
    ),
  );
};

// The checkout's tracked regular files under docs/ other than the index itself, the files the index links, and the
// glossary's entries.
const docs = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* path.fromFileUrl(new URL("../../../", import.meta.url));
  const tracked = yield* listTracked(root);
  const index = yield* fs.readFileString(path.join(root, "docs", "README.md"));
  const glossary = yield* fs.readFileString(path.join(root, "docs", "GLOSSARY.md"));

  const files = Function.pipe(
    tracked,
    Array.filter(({ link, file }) => !link && String.startsWith("docs/")(file) && file !== "docs/README.md"),
    Array.map(({ file }) => file),
  );

  const linked = Array.map(targetsOf(index), (target) => path.join("docs", target));

  return { files, linked, entries: entriesOf(glossary) };
});

describe("docs", () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })((live) => {
    live.effect("links every tracked file under docs/ from docs/README.md", () =>
      Effect.gen(function* () {
        const { files, linked } = yield* docs;

        expect(files).toContain("docs/guides/onboarding.md");
        expect(Array.difference(files, linked)).toEqual([]);
      }),
    );

    live.effect("links from docs/README.md only tracked files under docs/", () =>
      Effect.gen(function* () {
        const { files, linked } = yield* docs;

        expect(Array.difference(linked, files)).toEqual([]);
      }),
    );

    live.effect("has a glossary entry for every required term", () =>
      Effect.gen(function* () {
        const { entries } = yield* docs;

        const terms = Array.map(entries, ({ term }) => term);
        const missing = Array.filter(requiredTerms, (term) => !Array.contains(terms, String.toLowerCase(term)));

        expect(missing).toEqual([]);
      }),
    );

    live.effect("has text under every required term's entry", () =>
      Effect.gen(function* () {
        const { entries } = yield* docs;

        const required = Array.map(requiredTerms, String.toLowerCase);

        const empty = Function.pipe(
          entries,
          Array.filter(({ term, hasText }) => !hasText && Array.contains(required, term)),
          Array.map(({ term }) => term),
        );

        expect(empty).toEqual([]);
      }),
    );
  });
});
