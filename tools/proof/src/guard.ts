// The Claude Code PreToolUse hook for Bash (.claude/settings.json). It loads the policy only for a command that names
// something the policy reads, and it blocks on every failure of its own. Claude Code runs a call when a hook exits with
// any code but 0 and 2, and exit 2 blocks a PreToolUse call ("Exit code output", https://code.claude.com/docs/en/hooks).
/* oxlint-disable anti-slop/no-runtime-typeof, anti-slop/no-unknown-parameters -- this entry runs before effect is loaded, and without it, so it reads Claude Code's JSON by hand. */
import { mayRefuse } from "./triggers.ts";

const missingDependencies =
  "Blocked: this worktree has no node_modules, so the hook-bypass guard cannot check this command. Run `pnpm install` in this worktree first.";

// Exit 2 with the reason on stderr: Claude Code refuses the call and shows Claude the reason.
const block = (reason: string): never => {
  process.stderr.write(`Blocked: the hook-bypass guard ${reason}, so it refuses the command.\n`);

  return process.exit(2);
};

const deny = (reason: string) => {
  // oxlint-disable-next-line effecttsgo/global-json -- runs before effect is loaded, and without it.
  const denial = JSON.stringify({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
  });

  process.stdout.write(`${denial}\n`);
};

const describe = (error: unknown) => (error instanceof Error ? `${error.name}: ${error.message}` : "an unknown error");

const commandOf = (payload: unknown) => {
  if (typeof payload !== "object" || payload === null || !("tool_input" in payload)) {
    return undefined;
  }

  const input = payload.tool_input;

  if (typeof input !== "object" || input === null || !("command" in input)) {
    return undefined;
  }

  return typeof input.command === "string" ? input.command : undefined;
};

const chunks: Array<string> = [];

for await (const chunk of process.stdin) {
  chunks.push(String(chunk));
}

let payload: unknown;

try {
  // oxlint-disable-next-line effecttsgo/global-json, effecttsgo/prefer-effect-array -- runs before effect is loaded, and without it.
  payload = JSON.parse(chunks.join(""));
} catch (error) {
  block(`could not read Claude Code's input (${describe(error)})`);
}

const command = commandOf(payload) ?? block("found no Bash command in Claude Code's input");

if (mayRefuse(command)) {
  const policy = await import("./HookBypass.ts").catch((error: unknown) => {
    const missing =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ERR_MODULE_NOT_FOUND" &&
      // oxlint-disable-next-line effecttsgo/prefer-effect-string -- runs before effect is loaded, and without it.
      describe(error).includes("Cannot find package");

    if (missing) {
      deny(missingDependencies);

      return process.exit(0);
    }

    return block(`could not load its policy (${describe(error)})`);
  });

  try {
    const reason = policy.refusalText(command);

    if (reason !== undefined) {
      deny(reason);
    }
  } catch (error) {
    block(`failed while reading the command (${describe(error)})`);
  }
}
