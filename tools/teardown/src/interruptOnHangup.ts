import * as Effect from "effect/Effect";
import * as Function from "effect/Function";

// The shape of `tools/proof/src/interruptOnHangup.ts` on the gate branch. NodeRuntime.runMain interrupts on SIGINT and
// SIGTERM only (`repos/effect/packages/platform/node-shared/src/NodeRuntime.ts:59-60`), and a closed terminal or SSH
// session sends SIGHUP, which ends the process by Node's default action with no finalizer, so `teardown prod` would
// stop with PlanetScale's protection lifted. A closed terminal also fails every later write to it, so those errors are
// dropped and the finalizers still run. Any interrupt removes the listener that interrupts
// (`repos/effect/packages/effect/src/internal/effect.ts:1256`, `:1285-1287`) before the finalizers run, so a listener
// that does nothing is added when the race starts and stays for the rest of the process: a second SIGHUP while the
// protection is turned back on would otherwise end it there.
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

/** Interrupts the program on SIGHUP, as runMain does on SIGINT, so its masked steps and scopes run. */
export const interruptOnHangup = <A, E, R>(program: Effect.Effect<A, E, R>) => Effect.raceFirst(program, hangup);
