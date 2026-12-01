/* oxlint-disable effecttsgo/prefer-effect-string -- the guard reads this before effect is loaded, and without it. */

// The guard reads this before it loads the policy, which needs effect, so it imports nothing and runs in a worktree with
// no node_modules. It must hold for every command the policy refuses: each refusal names one of these words once quotes,
// backslashes and line continuations are gone, or is written with $'…', which can spell any of them.
const words = /no-veri|commit|lefthook|husky|hookspath|config|hooks|pourover-proof|send-pack|alias/u;

export const mayRefuse = (command: string) => {
  const plain = command
    .replaceAll("\\\n", "")
    .replaceAll(/['"\\]/gu, "")
    .toLowerCase();

  return command.includes("$'") || words.test(plain);
};
