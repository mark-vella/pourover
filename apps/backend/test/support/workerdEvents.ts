import * as Effect from "effect/Effect";
import * as Scheduler from "effect/Scheduler";

// workerd runs each event in its own I/O context and drops the tasks an event
// scheduled once that event has ended, so state built while serving one event
// cannot rely on that event to serve the next.
export const workerdEvents = () => {
  let current: string | undefined;
  const ended = new Set<string>();

  const runAs = (event: string | undefined, task: () => void) => {
    const previous = current;
    current = event;

    try {
      task();
    } finally {
      current = previous;
    }
  };

  const later = (task: () => void) => {
    const owner = current;

    const handle = setImmediate(() => {
      if (owner === undefined || !ended.has(owner)) {
        runAs(owner, task);
      }
    });

    return () => clearImmediate(handle);
  };

  const scheduler = new Scheduler.MixedScheduler("async", later);

  const enter = (event: string) =>
    Effect.callback<void>((resume) =>
      runAs(event, () => {
        later(() => resume(Effect.void));
      }),
    );

  const serve = <A, E, R>(event: string, effect: Effect.Effect<A, E, R>) =>
    enter(event).pipe(
      Effect.andThen(effect),
      Effect.ensuring(Effect.sync(() => ended.add(event))),
      Effect.provideService(Scheduler.Scheduler, scheduler),
    );

  return { serve, enter };
};
