import * as Effect from "effect/Effect";

import type * as InMemory from "@alchemy.run/domain/InMemory";

export const settle = (control: InMemory.Control) =>
  control.drain.pipe(
    Effect.andThen(Effect.yieldNow),
    Effect.andThen(control.idle),
    Effect.repeat({ until: (idle) => idle, times: 200 }),
    Effect.filterOrElse(
      (idle) => idle,
      () => Effect.die("the platform did not settle"),
    ),
    Effect.andThen(Effect.sync(() => [...control.failures])),
  );
