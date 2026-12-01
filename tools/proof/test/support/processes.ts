import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

// Whether a process, or with a negative id every process of a group, still exists (signal 0 touches nothing).
export const isAlive = (id: number) =>
  Effect.sync(() => {
    try {
      process.kill(id, 0);

      return true;
    } catch (error) {
      return Predicate.hasProperty(error, "code") && error.code === "EPERM";
    }
  });

// Kills a process group the test left behind, if it still exists.
export const killGroup = (group: number) =>
  Effect.sync(() => {
    try {
      process.kill(-group, "SIGKILL");
    } catch {
      // Already gone.
    }
  });

// Sends a signal to one process without waiting for it to end.
export const signal = (id: number, name: NodeJS.Signals) => Effect.sync(() => process.kill(id, name));
