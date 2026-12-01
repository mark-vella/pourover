import * as Interaction from "alchemy/Interaction";
import { InMemoryService, State } from "alchemy/State";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";

import { describe, expect, it } from "@effect/vitest";

import { AccountListing } from "../src/AccountListing.ts";
import { ReadOnlyAccount, WriteRefused } from "../src/ReadOnly.ts";
import { logins } from "./support/world.ts";

class Probe extends Context.Service<Probe, { readonly confirmed: boolean; readonly task: Exit.Exit<string> }>()(
  "@pourover/teardown/test/ReadOnly.test/Probe",
) {}

/** What an account layer sees when it asks to confirm an upgrade and to run a deploy, as Alchemy's store init does. */
const probe = Layer.effect(
  Probe,
  Effect.gen(function* () {
    const interaction = yield* Interaction.Interaction;
    const confirmed = yield* interaction.prompt.confirm({ message: "Upgrade the store?", initialValue: true });
    const task = yield* Effect.exit(interaction.task({ label: "Deploying the store" }, Effect.succeed("deployed")));

    return { confirmed, task };
  }),
);

const takesReadOnly = (account: ReadOnlyAccount<AccountListing | State, never>) => account;

describe("ReadOnlyAccount", () => {
  it.effect("is made only by `of`, which declines every confirmation and refuses every task", () =>
    Effect.gen(function* () {
      const unrefused = Layer.mergeAll(
        Layer.succeed(AccountListing, AccountListing.of({ list: Effect.succeed({ objects: [], logins }) })),
        Layer.succeed(State, InMemoryService()),
      );

      // @ts-expect-error -- a plain object is not a read-only account, so the census cannot be handed one; `tsrs --build` checks it.
      takesReadOnly({ layer: unrefused });

      const account = ReadOnlyAccount.of({ account: probe, services: Interaction.layerNonInteractive() });
      const context = yield* Layer.build(account.layer);
      const { confirmed, task } = Context.get(context, Probe);

      expect(confirmed).toBe(false);
      expect(task).toStrictEqual(Exit.die(WriteRefused.make({ task: "Deploying the store" })));
    }).pipe(Effect.scoped),
  );
});
