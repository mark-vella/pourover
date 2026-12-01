import * as Interaction from "alchemy/Interaction";
import { InMemoryService, State } from "alchemy/State";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import { describe, expect, it } from "@effect/vitest";

import { AccountListing } from "../src/AccountListing.ts";
import type { DeletingOptions } from "../src/Deleting.ts";
import { Deletion, DeletionScope, WritingAccount } from "../src/Deletion.ts";
import { Destroyer, type DestroyerService } from "../src/Destroyer.ts";
import { ReadOnlyAccount } from "../src/ReadOnly.ts";
import { logins } from "./support/world.ts";

type Options = DeletingOptions<never, never>;

/** Where the census takes its account, and where the deleting commands take theirs. */
const census = (account: Options["account"]) => account;

const deleting = (writer: Options["writer"]) => writer;

const readOnly = ReadOnlyAccount.of({
  account: Layer.mergeAll(
    Layer.succeed(AccountListing, AccountListing.of({ list: Effect.succeed({ objects: [], logins }) })),
    Layer.succeed(State, InMemoryService()),
  ),
  services: Interaction.layerNonInteractive(),
});

const writingOf = (deletion: Deletion) =>
  WritingAccount.of<Destroyer, never, never, never>({
    deletion,
    account: Layer.succeed(
      Destroyer,
      Destroyer.of({
        prepareStage: () => Effect.die("unused"),
        prepareProduction: () => Effect.die("unused"),
        apply: () => Effect.succeed([]),
        protectDatabase: () => Effect.succeed("none"),
      }),
    ),
    services: Layer.empty,
  });

const database = Option.some({ name: "pourover-database-prod-x", organization: "acme" });

describe("Deletion", () => {
  it("is made only from flags that confirm what they name", () => {
    expect(Deletion.ofStage({ stage: "dev", typed: "dev", confirm: "dev", production: "prod" })).toStrictEqual(
      Result.succeed(expect.objectContaining({ scope: DeletionScope.Stage({ stage: "dev" }) })),
    );
    expect(
      Result.isFailure(Deletion.ofStage({ stage: "prod", typed: "prod", confirm: "prod", production: "prod" })),
    ).toBe(true);
    expect(Result.isFailure(Deletion.ofStage({ stage: "dev", typed: "dev", confirm: "Dev", production: "prod" }))).toBe(
      true,
    );
    expect(Result.isFailure(Deletion.ofProduction({ stage: "prod", typed: "pourover", database }))).toBe(true);
    expect(Deletion.ofProduction({ stage: "prod", typed: "pourover-database-prod-x", database })).toStrictEqual(
      Result.succeed(expect.objectContaining({ scope: DeletionScope.Production({ stage: "prod", database }) })),
    );
    expect(Result.isSuccess(Deletion.ofProduction({ stage: "prod", typed: "prod", database: Option.none() }))).toBe(
      true,
    );
  });

  it("keeps the writing account and the read-only one apart", () => {
    const deletion = Deletion.ofStage({ stage: "dev", typed: "dev", confirm: "dev", production: "prod" });

    expect(Result.isSuccess(deletion)).toBe(true);

    if (Result.isFailure(deletion)) {
      return;
    }

    const writing = writingOf(deletion.success);

    // Each command takes its own account.
    census(() => readOnly);
    deleting(() => writing);

    // @ts-expect-error -- the census cannot be handed the writing account; `tsrs --build` checks it.
    census(() => writing);

    // @ts-expect-error -- a deleting command cannot be handed the read-only account; `tsrs --build` checks it.
    deleting(() => readOnly);

    // @ts-expect-error -- a plain object is not a writing account, so no entry can skip the confirming flags.
    deleting(() => ({ layer: writing.layer, deletion: deletion.success }));

    // @ts-expect-error -- only `Deletion.ofStage` and `Deletion.ofProduction` make a deletion.
    writingOf({ scope: DeletionScope.Stage({ stage: "dev" }) });

    expect(writing.deletion.scope).toStrictEqual(DeletionScope.Stage({ stage: "dev" }));
  });

  it("gives a stage's deletion no way to destroy another stage or to lift a protection", () => {
    const stage = Deletion.ofStage({ stage: "dev", typed: "dev", confirm: "dev", production: "prod" });
    const production = Deletion.ofProduction({ stage: "prod", typed: "prod", database: Option.none() });

    if (Result.isFailure(stage) || Result.isFailure(production)) {
      expect.unreachable();

      return;
    }

    // Typed only: each call is checked by `tsrs --build` and never run.
    const typed = (destroyer: DestroyerService) => [
      destroyer.prepareStage({ deletion: stage.success, stacks: ["Pourover"] }),
      destroyer.prepareProduction({ deletion: production.success }),
      destroyer.protectDatabase({ deletion: production.success, deadline: Duration.seconds(1) }),
      // @ts-expect-error -- the stage comes from the deletion; no destroy takes one.
      destroyer.prepareStage({ deletion: stage.success, stacks: ["Pourover"], stage: "prod" }),
      // @ts-expect-error -- only the production deletion plans the destroy whose protection is lifted.
      destroyer.prepareProduction({ deletion: stage.success }),
      // @ts-expect-error -- nor turns the production database's protection on or off.
      destroyer.protectDatabase({ deletion: stage.success, deadline: Duration.seconds(1) }),
      // @ts-expect-error -- and the production deletion is not a stage's.
      destroyer.prepareStage({ deletion: production.success, stacks: ["Pourover"] }),
      // @ts-expect-error -- only a prepare makes a prepared destroy, so no object of its fields lifts a protection.
      destroyer.apply({ prepared: { stage: "prod", stacks: [], database }, approved: true }),
    ];

    expect(typed).toBeTypeOf("function");
  });
});
