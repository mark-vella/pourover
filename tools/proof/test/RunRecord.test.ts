import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { type RunEntry, RunRecord, recordsDirectory, supersededRecords, writeRecord } from "../src/RunRecord.ts";

const commit = String.repeat(40)("a");

const entry = (title: string, status: RunEntry["status"] = "passed"): RunEntry => ({
  level: "local",
  file: "apps/infra/test/local/a.test.ts",
  title,
  fullName: title,
  status,
  durationMs: 1,
});

const recordAt = (iso: string, entries: ReadonlyArray<RunEntry>, suite = "test:local"): RunRecord => {
  const at = DateTime.makeUnsafe(iso);

  return {
    commit,
    dirty: false,
    startedAt: at,
    finishedAt: at,
    runs: [
      {
        level: "local",
        suite,
        on: { kind: "local", runtime: "workerd" },
        judgedBy: "test results",
        startedAt: at,
        finishedAt: at,
      },
    ],
    entries,
    guards: {},
    outcome: "passed",
  };
};

describe("supersededRecords", () => {
  it("drops an older record once a newer one ran its suite, a test renamed since included, and keeps another suite's", () => {
    const records = [
      { name: "renamed", record: recordAt("2026-11-01T00:00:00Z", [entry("a"), entry("an old title")]) },
      { name: "other suite", record: recordAt("2026-11-02T00:00:00Z", [entry("c")], "test:grants-local") },
      { name: "latest", record: recordAt("2026-11-03T00:00:00Z", [entry("a"), entry("a new title")]) },
    ];

    expect(supersededRecords(records)).toEqual(["renamed"]);
  });

  it("keeps an older record until one newer record ran every file it ran, so a file run alone keeps the others", () => {
    const inFile = (file: string, title: string): RunEntry => ({ ...entry(title), file });
    const auth = inFile("apps/infra/test/local/auth.test.ts", "signs in");
    const onboarding = inFile("apps/infra/test/local/onboarding.test.ts", "onboards");

    const records = [
      { name: "auth alone", record: recordAt("2026-11-01T00:00:00Z", [auth]) },
      { name: "onboarding alone", record: recordAt("2026-11-02T00:00:00Z", [onboarding]) },
    ];

    const both = { name: "both", record: recordAt("2026-11-03T00:00:00Z", [auth, onboarding]) };

    expect({
      partial: supersededRecords(records),
      whole: supersededRecords([...records, both]),
    }).toEqual({ partial: [], whole: ["auth alone", "onboarding alone"] });
  });
});

describe("writeRecord", () => {
  it.layer(NodeServices.layer)((repo) => {
    repo.effect("removes a .partial file an earlier writer left, and leaves none when its own rename fails", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-records-" });
        const directory = path.join(root, recordsDirectory);
        const partials = Effect.map(fs.readDirectory(directory), Array.filter(String.endsWith(".partial")));

        yield* fs.makeDirectory(directory, { recursive: true });
        yield* fs.writeFileString(path.join(directory, "2026-10-31-killed-local.json.partial"), "{");

        const { file } = yield* writeRecord({ root, record: recordAt("2026-11-01T00:00:00Z", [entry("a")]) });
        const afterWrite = yield* partials;

        const blocked = recordAt("2026-11-02T00:00:00Z", [entry("a")]);
        const blockedName = String.replace("2026-11-01", "2026-11-02")(path.basename(file));

        yield* fs.makeDirectory(path.join(directory, blockedName, "held"), { recursive: true });

        const failed = yield* writeRecord({ root, record: blocked }).pipe(Effect.isFailure);
        const afterFailure = yield* partials;

        expect({ afterWrite, failed, afterFailure }).toEqual({ afterWrite: [], failed: true, afterFailure: [] });
      }),
    );

    repo.effect("logs a .partial file it cannot remove after a failed write, and still fails the write", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-records-" });
        const directory = path.join(root, recordsDirectory);
        const record = recordAt("2026-11-01T00:00:00Z", [entry("a")]);
        const lines: globalThis.Array<string> = [];

        const refusing: FileSystem.FileSystem = {
          ...fs,
          rename: () => Effect.fail(PlatformError.badArgument({ module: "FileSystem", method: "rename" })),
          remove: (removed, options) =>
            String.endsWith(".partial")(removed)
              ? Effect.fail(PlatformError.badArgument({ module: "FileSystem", method: "remove" }))
              : fs.remove(removed, options),
        };

        const failed = yield* writeRecord({ root, record }).pipe(
          Effect.provideService(FileSystem.FileSystem, refusing),
          Effect.provideService(
            Logger.CurrentLoggers,
            new Set([Logger.map(Logger.formatLogFmt, (line) => lines.push(line))]),
          ),
          Effect.provideService(References.MinimumLogLevel, "All"),
          Effect.isFailure,
        );

        const left = yield* Effect.map(fs.readDirectory(directory), Array.filter(String.endsWith(".partial")));

        expect({
          failed,
          left: left.length,
          logged: Array.filter(lines, (line) =>
            String.includes('message="Proof record partial file not removed; the next write removes it"')(line),
          ).length,
        }).toEqual({ failed: true, left: 1, logged: 1 });
      }),
    );
  });
});

const encoded = (entries: ReadonlyArray<RunEntry>) => {
  const at = "2026-11-01T00:00:00.000Z";

  return {
    commit,
    dirty: false,
    startedAt: at,
    finishedAt: at,
    runs: [
      {
        level: "local",
        suite: "test:local",
        on: { kind: "local", runtime: "workerd" },
        judgedBy: "test results",
        startedAt: at,
        finishedAt: at,
      },
    ],
    entries,
    guards: {},
    outcome: "passed",
  };
};

describe("RunRecord", () => {
  it.effect("decodes a passed record, and refuses one that holds a failed test or a test of a level no run has", () =>
    Effect.gen(function* () {
      const decodes = (input: ReturnType<typeof encoded>) =>
        Schema.decodeUnknownEffect(RunRecord)(input).pipe(Effect.isSuccess);

      const valid = yield* decodes(encoded([entry("a"), { ...entry("not timed"), durationMs: null }]));
      const failedInside = yield* decodes(encoded([entry("a", "failed")]));
      const foreignLevel = yield* decodes(encoded([{ ...entry("a"), level: "deployed" }]));

      expect({ valid, failedInside, foreignLevel }).toEqual({ valid: true, failedInside: false, foreignLevel: false });
    }),
  );
});

describe("RunRecord's file timings", () => {
  const timing = {
    file: "apps/infra/test/local/a.test.ts",
    startTs: 1_000,
    endTs: 2_000,
    collectMs: 12.5,
    beforeAllMs: 400,
    testMs: 220,
    afterAllMs: 380,
  };

  it.layer(NodeServices.layer)((files) => {
    files.effect("decodes a record the runner wrote before it kept timings, as one without any", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;

        // The record committed at 27317f0d1f, at 2f1f92cbfe's run, with one entry of each level and their guards.
        const fixture = yield* path.fromFileUrl(new URL("fixtures/pre-file-timings-record.json", import.meta.url));
        const text = yield* fs.readFileString(fixture);
        const record = yield* Schema.decodeEffect(Schema.fromJsonString(RunRecord))(text);

        expect({ commit: record.commit, entries: record.entries.length, timings: "fileTimings" in record }).toEqual({
          commit: "2f1f92cbfed387dc5b31be04a718da163b3efa0e",
          entries: 3,
          timings: false,
        });
      }),
    );
  });

  it.effect("decodes a record with timings, and refuses one whose timing is missing a field or not finite", () =>
    Effect.gen(function* () {
      const decode = Schema.decodeUnknownEffect(RunRecord);
      const base = encoded([entry("a")]);
      const { afterAllMs: _dropped, ...missing } = timing;

      const record = yield* decode({ ...base, fileTimings: [timing] });

      const infinite = { ...timing, testMs: Number.POSITIVE_INFINITY };
      const missingFails = yield* Effect.isFailure(decode({ ...base, fileTimings: [missing] }));
      const infiniteFails = yield* Effect.isFailure(decode({ ...base, fileTimings: [infinite] }));
      const textFails = yield* Effect.isFailure(decode({ ...base, fileTimings: [{ ...timing, beforeAllMs: "400" }] }));
      const notAnArrayFails = yield* Effect.isFailure(decode({ ...base, fileTimings: timing }));

      const refused = { missing: missingFails, infinite: infiniteFails, text: textFails, notAnArray: notAnArrayFails };

      expect({ timings: record.fileTimings, refused }).toEqual({
        timings: [timing],
        refused: { missing: true, infinite: true, text: true, notAnArray: true },
      });
    }),
  );
});
