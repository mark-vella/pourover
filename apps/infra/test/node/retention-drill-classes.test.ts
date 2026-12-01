import type { CompiledStack } from "alchemy/Stack";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

import { expect, it } from "@effect/vitest";

import { declaredClasses, drill } from "../account-case-retention/DrillStack.ts";
import { evaluated } from "../support/evaluated.ts";

/** A class a Worker hosts is bound without a `scriptName` (`@alchemy.run/cloudflare/src/Workers/DurableObject.ts:1497-1512`). */
const DurableObjectBinding = Schema.Struct({
  type: Schema.Literal("durable_object_namespace"),
  className: Schema.String,
  scriptName: Schema.optional(Schema.Unknown),
});

const Declared = Schema.Struct({ bindings: Schema.Array(Schema.Unknown) });

const hostedDurableObjects = <A>(declared: CompiledStack<A>) =>
  Effect.succeed(
    Array.sort(
      Array.dedupe(
        Array.flatMap(Record.values(declared.bindings), (bound) =>
          Array.flatMap(bound, ({ data }) =>
            Array.flatMap(
              Option.match(Schema.decodeUnknownOption(Declared)(data), {
                onNone: () => [],
                onSome: ({ bindings }) => bindings,
              }),
              (binding) =>
                Option.match(Schema.decodeUnknownOption(DurableObjectBinding)(binding), {
                  onNone: () => [],
                  onSome: ({ className, scriptName }) => (scriptName === undefined ? [className] : []),
                }),
            ),
          ),
        ),
      ),
      Order.String,
    ),
  );

it.effect("the deployed retention drill expects every Durable Object class its stack declares", () =>
  Effect.gen(function* () {
    const classes = yield* evaluated(drill, "u8drill", hostedDurableObjects);

    expect(classes).toStrictEqual(declaredClasses);
  }),
);
