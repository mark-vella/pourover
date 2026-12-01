import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { hookBypassReason } from "../src/HookBypass.ts";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

const source = (file: string) =>
  Path.Path.pipe(Effect.flatMap((path) => path.fromFileUrl(new URL(file, import.meta.url))));

// Runs a guard script as Claude Code does: the PreToolUse payload on stdin, the decision on stdout or the exit code.
const runGuard = Effect.fnUntraced(function* (guard: string, stdin: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const [stdout, stderr, exitCode] = yield* Effect.scoped(
    Effect.flatMap(
      spawner.spawn(ChildProcess.make("node", [guard], { stdin: Stream.make(new TextEncoder().encode(stdin)) })),
      (handle) =>
        Effect.all(
          [
            handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
            handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
            handle.exitCode,
          ],
          { concurrency: "unbounded" },
        ),
    ),
  );

  return { stdout, stderr, exitCode };
});

const bashPayload = (command: string | number) =>
  encodeJson({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } });

const denial = (reason: string) => ({
  hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
});

// A copy of the guard in a folder with no node_modules, with the policy as given.
const copyGuard = Effect.fnUntraced(function* (policy: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folder = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-guard-" });
  const guard = yield* source("../src/guard.ts");
  const triggers = yield* source("../src/triggers.ts");

  yield* fs.copyFile(guard, path.join(folder, "guard.ts"));
  yield* fs.copyFile(triggers, path.join(folder, "triggers.ts"));
  yield* fs.writeFileString(path.join(folder, "HookBypass.ts"), policy);

  return path.join(folder, "guard.ts");
});

describe("the Claude Code hook", () => {
  it.layer(NodeServices.layer)((hook) => {
    hook.effect(
      "denies a push with the hooks turned off",
      () =>
        Effect.gen(function* () {
          const guard = yield* source("../src/guard.ts");
          const payload = yield* bashPayload("LEFTHOOK=0 git push");
          const { stdout, exitCode } = yield* runGuard(guard, payload);
          const decoded = yield* decodeJson(stdout);

          expect(exitCode).toBe(0);
          expect(decoded).toEqual(denial(hookBypassReason));
        }),
      20_000,
    );

    hook.effect(
      "says nothing about an ordinary command, so the normal permission flow decides",
      () =>
        Effect.gen(function* () {
          const guard = yield* source("../src/guard.ts");
          const push = yield* bashPayload("git push origin t3/align-gate");
          const list = yield* bashPayload("ls -la");
          const pushed = yield* runGuard(guard, push);
          const listed = yield* runGuard(guard, list);

          expect([pushed.stdout, pushed.exitCode, listed.stdout, listed.exitCode]).toEqual(["", 0, "", 0]);
        }),
      20_000,
    );

    hook.effect(
      "blocks with exit 2 when its input is not a Bash call it can read",
      () =>
        Effect.gen(function* () {
          const guard = yield* source("../src/guard.ts");
          const notJson = yield* runGuard(guard, "not json");
          const numberCommand = yield* bashPayload(42);
          const notString = yield* runGuard(guard, numberCommand);

          expect([notJson.exitCode, notString.exitCode]).toEqual([2, 2]);
          expect(notJson.stderr).toContain("could not read Claude Code's input");
          expect(notString.stderr).toContain("found no Bash command");
        }),
      20_000,
    );

    hook.effect(
      "blocks with exit 2 when its policy fails to load, and says why",
      () =>
        Effect.gen(function* () {
          const guard = yield* copyGuard("export const refusalText = (;\n");
          const payload = yield* bashPayload("git push origin main --no-verify");
          const { stdout, stderr, exitCode } = yield* runGuard(guard, payload);

          expect({ stdout, exitCode }).toEqual({ stdout: "", exitCode: 2 });
          expect(stderr).toContain("could not load its policy (SyntaxError");
        }),
      20_000,
    );

    hook.effect(
      "denies a command the policy would read, and allows any other, in a worktree with no node_modules",
      () =>
        Effect.gen(function* () {
          const policy = yield* source("../src/HookBypass.ts");
          const fs = yield* FileSystem.FileSystem;
          const text = yield* fs.readFileString(policy);
          const guard = yield* copyGuard(text);
          const commit = yield* bashPayload("git commit --no-verify -m wip");
          const status = yield* bashPayload("git status");
          const read = yield* bashPayload("cat tsconfig.json");
          const denied = yield* runGuard(guard, commit);
          const allowed = yield* runGuard(guard, status);
          const decoded = yield* decodeJson(denied.stdout);

          // A trigger word matches inside a longer word, here "config" in tsconfig.json.
          const readDenied = yield* runGuard(guard, read);
          const readDecoded = yield* decodeJson(readDenied.stdout);

          expect(decoded).toEqual(
            denial(
              "Blocked: this worktree has no node_modules, so the hook-bypass guard cannot check this command. Run `pnpm install` in this worktree first.",
            ),
          );
          expect([denied.exitCode, allowed.stdout, allowed.exitCode]).toEqual([0, "", 0]);
          expect(readDecoded).toEqual(decoded);
        }),
      20_000,
    );
  });
});
