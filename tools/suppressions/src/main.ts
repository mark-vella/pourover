import * as Array from "effect/Array";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as String from "effect/String";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { type Tally, count, kinds, totals } from "./Suppressions.ts";

const row = (name: string, tally: Tally) =>
  `${name}: ${Array.join(
    Array.map(kinds, (kind) => `${kind} ${tally[kind]}`),
    ", ",
  )}`;

// Prints the directives of every counted file by workspace, as tools/suppressions/budget.json holds them, then the total.
const main = Effect.gen(function* () {
  const path = yield* Path.Path;

  // This module is `tools/suppressions/src/main.ts`, so the checkout is three folders up, wherever the process started.
  const root = yield* path.fromFileUrl(new URL("../../../", import.meta.url));
  const counts = yield* count({ root });

  const rows = Array.map(
    Array.sort(
      Record.toEntries(counts),
      Order.mapInput(String.Order, ([name]: readonly [string, Tally]) => name),
    ),
    ([name, tally]) => row(name, tally),
  );

  yield* Console.log(Array.join(Array.append(rows, row("total", totals(counts))), "\n"));
});

main.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
