import * as Interaction from "alchemy/Interaction";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

/** Alchemy asked to run a task that would change the account, and the census refused it. */
export class WriteRefused extends Schema.TaggedError<WriteRefused, { readonly brand: unique symbol }>()(
  "WriteRefused",
  { task: Schema.String },
) {}

/**
 * Opening Alchemy's Cloudflare state store deploys a missing store, upgrades an outdated one and logs in to it, each as
 * an `interaction.task` (`StateStore/State.ts:117-130`, `:270-277`, `:594-654` in `@alchemy.run/cloudflare`), and those
 * are the only tasks in Alchemy and its Cloudflare package. Each writes to the account: the login uploads a probe
 * script to read the store's token (`readSecretViaEdge`, `StateStore/State.ts:902-958`). An upgrade also asks first
 * (`alchemy/src/State/Provisioning.ts:82-87`). This `Interaction` dies on every task before it starts, naming it, and
 * answers no to every confirmation, so nothing under it can deploy, upgrade or log in to the store. It does not stop
 * the writes Alchemy makes outside a task: a refreshed profile login and its local files under `~/.alchemy`.
 */
const refusingWrites = Layer.effect(
  Interaction.Interaction,
  Effect.map(Interaction.Interaction, (current) =>
    Interaction.Interaction.of({
      ...current,
      prompt: { ...current.prompt, confirm: () => Effect.succeed(false) },
      task: ({ label }) => Effect.die(WriteRefused.make({ task: label })),
    }),
  ),
);

/**
 * The account a census reads: its listing and state store, built under the refusing `Interaction`. Only
 * {@link ReadOnlyAccount.of} makes one, and the census takes nothing else, so no entry can hand it an account that
 * runs under an `Interaction` that writes. The private field makes the type nominal: a private constructor alone does
 * not, so without it a plain `{ layer }` would pass (`test/ReadOnly.test.ts` holds one under `@ts-expect-error`).
 */
export class ReadOnlyAccount<A, E> {
  declare private readonly madeByOf: true;
  readonly layer: Layer.Layer<A, E>;

  private constructor(layer: Layer.Layer<A, E>) {
    this.layer = layer;
  }

  /**
   * `account` built over `services`, which supply what it needs and the `Interaction` the refusal wraps. The refusal
   * sits between the two, so it is the `Interaction` every layer of `account` sees.
   */
  static readonly of = <Out, E1, R, E2>({
    account,
    services,
  }: {
    readonly account: Layer.Layer<Out, E1, R>;
    readonly services: Layer.Layer<NoInfer<R> | Interaction.Interaction, E2>;
  }) => new ReadOnlyAccount<Out, E1 | E2>(Layer.provide(Layer.provide(account, refusingWrites), services));
}
