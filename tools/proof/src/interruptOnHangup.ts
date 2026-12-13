import * as Effect from "effect/Effect";
import * as Function from "effect/Function";

// NodeRuntime.runMain interrupts on SIGINT and SIGTERM only (platform-node-shared/src/NodeRuntime.ts:52-60), and a
// closed terminal or SSH session sends SIGHUP. Without this the process dies there with no finalizer, so the suites it
// started in their own process groups keep running and the heavy-run lock stays. A closed terminal also fails every
// later write to it, so those errors are dropped and the finalizers still run. Any interrupt, by SIGHUP, SIGINT or
// SIGTERM, removes the listener that interrupts (callbackOptions, effect/src/internal/effect.ts:1309, :1334-1338)
// before the finalizers run. So a listener that does nothing is added when the race starts and stays for the rest of
// the process: a SIGHUP while the run stops, after any of the three, would otherwise end it, and its suites with it,
// by Node's default action.
const hangup = Effect.callback<never>((resume) => {
  const onHangup = () => {
    process.stdout.on("error", Function.constVoid);
    process.stderr.on("error", Function.constVoid);
    resume(Effect.interrupt);
  };

  process.on("SIGHUP", Function.constVoid);
  process.once("SIGHUP", onHangup);

  return Effect.sync(() => {
    process.off("SIGHUP", onHangup);
  });
});

/** Interrupts `program` on `SIGHUP` (as `NodeRuntime.runMain` does on `SIGINT`) so its scopes close cleanly. */
export const interruptOnHangup = <A, E, R>(program: Effect.Effect<A, E, R>) => Effect.raceFirst(program, hangup);
