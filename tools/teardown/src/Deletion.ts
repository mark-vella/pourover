import * as Data from "effect/Data";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

/** The production database as its state row names it: what PlanetScale's delete and its settings call act on. */
export type ProductionDatabase = { readonly name: string; readonly organization: string };

/** What the person asked to delete, by name, on the command line. */
export type DeletionScope = Data.TaggedEnum<{
  /** Every catalogued stack on one stage that is not the production stage. */
  Stage: { readonly stage: string };
  /**
   * The production stage, and the database the person confirmed by typing its name, or `None` when its state row was
   * gone, so the destroy holds no database and the stage's name was the confirmation.
   */
  Production: { readonly stage: string; readonly database: Option.Option<ProductionDatabase> };
}>;

export const DeletionScope = Data.taggedEnum<DeletionScope>();

export type StageScope = Data.TaggedEnum.Value<DeletionScope, "Stage">;

export type ProductionScope = Data.TaggedEnum.Value<DeletionScope, "Production">;

/**
 * A deletion the person confirmed with the command's flags. Only {@link Deletion.ofStage} and
 * {@link Deletion.ofProduction} make one, and each refuses flags that do not confirm what they name. The scope is in
 * the type, so an operation that may run only for the production deletion, such as lifting its protection, takes a
 * `Deletion<ProductionScope>`, which a stage's deletion is not. The private field makes the type nominal.
 */
export class Deletion<S extends DeletionScope = DeletionScope> {
  declare private readonly madeFromFlags: true;
  readonly scope: S;

  private constructor(scope: S) {
    this.scope = scope;
  }

  /**
   * `teardown stage --stage <s> --confirm <s>`: `confirm` must be the stage exactly as `typed`, and the `stage` the
   * catalogue read it as must not be the production stage, which only `teardown prod` deletes.
   */
  static readonly ofStage = ({
    stage,
    typed,
    confirm,
    production,
  }: {
    readonly stage: string;
    readonly typed: string;
    readonly confirm: string;
    readonly production: string;
  }): Result.Result<Deletion<StageScope>, string> => {
    if (stage === production) {
      return Result.fail(
        `teardown stage refuses ${production}: it deletes the production database for good. Use \`pnpm teardown prod\`.`,
      );
    }

    return confirm === typed
      ? Result.succeed(new Deletion(DeletionScope.Stage({ stage })))
      : Result.fail(
          `teardown stage refused: --confirm "${confirm}" is not --stage "${typed}". Type the stage twice. Nothing was deleted.`,
        );
  };

  /**
   * `teardown prod --confirm-delete <name>`: `typed` must be the name of the database its state row holds, or, when that
   * row is gone, the stage's name.
   */
  static readonly ofProduction = ({
    stage,
    typed,
    database,
  }: {
    readonly stage: string;
    readonly typed: string;
    readonly database: Option.Option<ProductionDatabase>;
  }): Result.Result<Deletion<ProductionScope>, string> => {
    const expected = Option.match(database, { onNone: () => stage, onSome: ({ name }) => name });

    return typed === expected
      ? Result.succeed(new Deletion(DeletionScope.Production({ stage, database })))
      : Result.fail(
          `teardown prod refused: --confirm-delete "${typed}" is not "${expected}". Type it exactly. Nothing was deleted.`,
        );
  };
}

/**
 * The account a command that deletes runs against: its layer, built over services whose `Interaction` runs every task
 * Alchemy asks for, and the {@link Deletion} that confirmed it. Only {@link WritingAccount.of} makes one, and it needs a
 * `Deletion`, so the deleting commands take nothing else, and the census, which takes a `ReadOnlyAccount`, cannot be
 * handed one. The private field makes the type nominal, as `ReadOnlyAccount`'s does
 * (`test/Deletion.test.ts` holds both mix-ups under `@ts-expect-error`). `deletion` records what the flags confirmed and
 * limits nothing: what a destroy deletes is decided by the `Destroyer`, from the `Deletion` each of its operations
 * takes.
 */
export class WritingAccount<A, E> {
  declare private readonly madeFromDeletion: true;
  readonly layer: Layer.Layer<A, E>;
  readonly deletion: Deletion;

  private constructor(layer: Layer.Layer<A, E>, deletion: Deletion) {
    this.layer = layer;
    this.deletion = deletion;
  }

  /** `account` built over `services`, for the deletion the flags confirmed. */
  static readonly of = <Out, E1, R, E2>({
    deletion,
    account,
    services,
  }: {
    readonly deletion: Deletion;
    readonly account: Layer.Layer<Out, E1, R>;
    readonly services: Layer.Layer<NoInfer<R>, E2>;
  }) => new WritingAccount<Out, E1 | E2>(Layer.provide(account, services), deletion);
}
