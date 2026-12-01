import { type PersistedState, State, type StateService, StateStoreError } from "alchemy/State";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as CliError from "effect/cli/CliError";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Formatter from "effect/Formatter";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

import type { AccountListing, CensusIncomplete } from "./AccountListing.ts";
import { Census, type CensusReport, type GuardedDatabase, Leftover, bootstrapAdvice, storeProblem } from "./Census.ts";
import {
  type NotOurs,
  type NotOursSending,
  type OwnedStack,
  knownStage,
  knownStages,
  sendingListProblems,
} from "./OwnedName.ts";
import { type ReadOnlyAccount, WriteRefused } from "./ReadOnly.ts";

const reasons = {
  "stage-not-standing": "stage must not stand",
  "no-state-row": "no state row",
  "stage-must-be-empty": "stage must hold nothing",
  "stack-not-catalogued": "stack not in the catalogue",
  "looks-ours": "looks like ours, does not parse back",
  "listed-but-generated":
    "notOurs lists it, but a name Alchemy could have generated is never taken as another project's; it fails every census until it is removed or renamed",
  "no-row-names-it":
    "no state row of ours names it, and its name is not generated; if it is another project's, list its zone and domain in notOursSending",
  "no-row-on-mail-zone":
    "no state row of ours names it, and it is on MAIL_ZONE_ID, which notOursSending may not list; it fails every census until it is removed or a deploy of ours records it",
} satisfies Record<Leftover["why"], string>;

export const leftoverLine = (leftover: Leftover) =>
  Leftover.$match(leftover, {
    Cloud: ({ type, name, stack, stage, id, why }) =>
      `left over  ${stage}  ${type}  ${name}  (${stack} ${id}: ${reasons[why]})`,
    Row: ({ stack, stage, fqn, why }) => `left over  ${stage}  state row  ${stack} ${fqn}  (${reasons[why]})`,
    Unattributed: ({ type, name, why }) => `unattributed  ${type}  ${name}  (${reasons[why]})`,
  });

export const stageOf = (leftover: Leftover) =>
  Leftover.$match(leftover, {
    Cloud: ({ stage }) => Option.some(stage),
    Row: ({ stage }) => Option.some(stage),
    Unattributed: () => Option.none<string>(),
  });

/** What `pnpm teardown protect` needs to turn a database's flag on. */
export const protectCommandFor = ({ name, organization }: { readonly name: string; readonly organization: string }) =>
  `pnpm teardown protect --database ${name} --organization ${organization}`;

const databaseLine = (database: GuardedDatabase) =>
  database.on
    ? `deletion protection  ${database.stage}  ${database.name}  on`
    : `deletion protection  ${database.stage}  ${database.name}  off: PlanetScale will delete it on request, and a deploy does not turn it on. Turn it on with: ${protectCommandFor(database)}`;

/** Why a census fails: what is left over, and every database on a standing stage whose deletion protection is off. */
export const censusProblems = (report: CensusReport) =>
  Array.getSomes([
    Array.isReadonlyArrayNonEmpty(report.leftovers)
      ? Option.some(`${report.leftovers.length} left over`)
      : Option.none(),
    Function.pipe(
      report.databases,
      Array.filter(({ on }) => !on),
      Option.liftPredicate(Array.isReadonlyArrayNonEmpty),
      Option.map((off) => `${off.length} with PlanetScale's deletion protection off`),
    ),
  ]);

/**
 * The report, one object per line, grouped by stage, then the deletion flag of each database on a standing stage, then
 * the objects the not-ours list names and the state store's stacks of other projects.
 */
export const reportLines = ({
  report: { standing, databases, leftovers, foreignStacks, listed },
  stage,
}: {
  readonly report: CensusReport;
  readonly stage: Option.Option<string>;
}) => [
  `${Option.match(stage, { onNone: () => "census", onSome: (only) => `census of stage ${only}` })}: ${standing.length} standing, ${leftovers.length} left over`,
  ...Function.pipe(
    standing,
    Array.sort(Order.mapInput(Order.String, (object: (typeof standing)[number]) => `${object.stage} ${object.name}`)),
    Array.map((object) => `standing  ${object.stage}  ${object.type}  ${object.name}  (${object.stack})`),
  ),
  ...Function.pipe(
    leftovers,
    Array.sort(
      Order.mapInput(
        Order.String,
        (leftover: Leftover) => `${Option.getOrElse(stageOf(leftover), () => "~")} ${leftoverLine(leftover)}`,
      ),
    ),
    Array.map(leftoverLine),
  ),
  ...Function.pipe(
    databases,
    Array.sort(Order.mapInput(Order.String, (database: GuardedDatabase) => `${database.stage} ${database.name}`)),
    Array.map(databaseLine),
  ),
  ...Function.pipe(
    listed,
    Array.sort(Order.mapInput(Order.String, (object: (typeof listed)[number]) => `${object.type} ${object.name}`)),
    Array.map(({ type, name, reason }) => `not ours  ${type}  ${name}  (listed: ${reason})`),
  ),
  ...Function.pipe(
    foreignStacks,
    Array.sort(Order.String),
    Array.map((name) => `not ours  state stack  ${name}  (another project's, not read)`),
  ),
];

export const userError = (message: string) => (cause: unknown) =>
  Effect.fail(CliError.UserError.make({ cause, userMessage: message }));

const writeLines = (output: "stdout" | "stderr") =>
  Effect.fnUntraced(function* (lines: ReadonlyArray<string>) {
    const stdio = yield* Stdio.Stdio;

    yield* Stream.run(
      Stream.make(
        Array.join(
          Array.map(lines, (line) => `${line}\n`),
          "",
        ),
      ),
      stdio[output](),
    );
  });

/** Writes lines to standard output, each ended by a newline. */
export const printLines = writeLines("stdout");

/** Writes lines to standard error, each ended by a newline. */
export const printErrorLines = writeLines("stderr");

/**
 * The mail zone and domain the census runs with, read as prod deploys them (`apps/infra/src/MailSendingSubdomain.ts`):
 * `MAIL_ZONE_ID`, and the domain of `MAIL_FROM`. `None` unless both are set.
 */
const mailSettings = Effect.map(
  Config.all({
    zone: Config.option(Config.String("MAIL_ZONE_ID")),
    from: Config.option(Config.String("MAIL_FROM")),
  }),
  ({ zone, from }) => ({
    zone,
    both: Option.zipWith(zone, from, (zoneId, address) => ({
      zone: zoneId,
      domain: Option.match(String.lastIndexOf("@")(address), {
        onNone: () => address,
        onSome: (at) => String.slice(at + 1)(address),
      }),
    })),
  }),
);

/**
 * Refuses a census whose not-ours list for sending subdomains it cannot trust, and answers `MAIL_ZONE_ID`, which the
 * census needs to say why a sending subdomain on our zone cannot be listed.
 */
export const checkedMailZone = Effect.fnUntraced(function* ({
  notOursSending,
}: {
  readonly notOursSending: ReadonlyArray<NotOursSending>;
}) {
  const { zone, both } = yield* mailSettings;
  const problems = sendingListProblems({ notOursSending, mail: both });

  if (Array.isReadonlyArrayNonEmpty(problems)) {
    return yield* userError(
      Array.join(
        [
          "census refused: the census cannot trust its not-ours list for sending subdomains",
          ...Array.map(problems, (problem) => `  ${problem}`),
        ],
        "\n",
      ),
    )(problems);
  }

  return zone;
});

const incompleteMessage = ({ failures }: CensusIncomplete) =>
  Array.join(
    [
      "census incomplete: the census could not look at everything, so an empty answer proves nothing",
      ...Array.map(failures, ({ source, message }) => `  ${source}: ${message}`),
    ],
    "\n",
  );

/**
 * What a refused task's label says about the store, and what clears it, from the labels Alchemy gives its tasks
 * (`@alchemy.run/cloudflare/src/StateStore/State.ts:119`, `:272`, `:595`).
 *
 * The login task is refused too, because it is not a read: it creates an edge-preview session and uploads a probe
 * script to the store's Worker to read its token (`readSecretViaEdge` at `State.ts:613` and `:917`; `createUploadToken`
 * and `uploadScript` in `EdgeSession.ts:62-104`). Alchemy runs it when this machine holds no usable cached store login
 * for the profile (`State.ts:177-180`, `:578-591`) or the store refused the cached one (`:140-147`), and it caches the
 * login only outside CI (`:640-650`), so a census in CI cannot open the store.
 */
const refusalHints = (profile: Option.Option<string>): ReadonlyArray<readonly [prefix: string, hint: string]> => {
  const flag = Option.match(profile, { onNone: () => "", onSome: (name) => ` --profile ${name}` });

  return [
    [
      "Deploying",
      `the account has no state store.\n  To clear it, ${bootstrapAdvice({ action: "bootstrap", command: "alchemy state bootstrap --backend cloudflare" })}.`,
    ],
    ["Updating", "the account's state store is out of date"],
    [
      "Refreshing",
      Array.join(
        [
          "this machine holds no usable cached login for the state store, and logging in uploads a probe to the account.",
          `  To clear it, run \`pnpm --filter @pourover/infra exec alchemy state ls --backend cloudflare${flag}\` once on`,
          "  this machine, outside CI, then run the census again. It logs in by uploading a short-lived probe script to",
          "  the account, and caches the login. If the store is out of date, it then asks to upgrade it, with yes as the",
          "  default answer; yes upgrades the account's shared state store in place. The census itself changes nothing in",
          "  the account. In CI, Alchemy never caches that login, so a census there cannot complete.",
        ],
        "\n",
      ),
    ],
  ];
};

/**
 * Why the account layer did not build. A task the read-only `Interaction` refused and a state store that did not open
 * make the census incomplete; anything else, such as a wrong profile or an expired login, is printed as it came.
 */
const startMessage = (cause: Cause.Cause<unknown>, profile: Option.Option<string>) => {
  const reason = Cause.squash(cause);

  if (Schema.is(WriteRefused)(reason)) {
    const hint = Array.findFirst(refusalHints(profile), ([prefix]) => String.startsWith(prefix)(reason.task));

    return Array.join(
      [
        `census incomplete: opening the state store asked to run "${reason.task}", and the census refuses every task Alchemy asks to run`,
        ...Array.fromOption(Option.map(hint, ([, text]) => `  ${text}`)),
      ],
      "\n",
    );
  }

  if (reason instanceof StateStoreError) {
    const { problem, action } = storeProblem(reason);

    return Array.join(
      [
        `census incomplete: the state store did not open: ${problem}`,
        ...Array.fromOption(Option.map(action, (next) => `  To clear it, ${next}.`)),
      ],
      "\n",
    );
  }

  return `census could not start: ${Formatter.format(reason)}`;
};

/** The census's read-only account, built in the caller's scope, or the reason it could not open. */
export const openReadOnly = <E>({
  account,
  profile,
}: {
  readonly account: ReadOnlyAccount<AccountListing | State, E>;
  readonly profile: Option.Option<string>;
}) =>
  Layer.build(Layer.provideMerge(Census.layer, account.layer)).pipe(
    Effect.catchCause((cause) => userError(startMessage(cause, profile))(cause)),
  );

/** Takes the census in a context {@link openReadOnly} built. An incomplete census fails; it is never clean. */
export const takeCensus = ({
  context,
  scope,
}: {
  readonly context: Context.Context<Census>;
  readonly scope: Parameters<Census["Service"]["take"]>[0];
}) =>
  Effect.gen(function* () {
    const census = yield* Census;

    return yield* census.take(scope);
  }).pipe(
    Effect.provideContext(context),
    Effect.catchTag("CensusIncomplete", (incomplete) => userError(incompleteMessage(incomplete))(incomplete)),
  );

const stateIncomplete = (error: StateStoreError) => {
  const { problem } = storeProblem(error);

  return userError(`census incomplete: the state store did not answer: ${problem}`)(error);
};

/** One state row of a catalogued stack. */
export type StoredRow = {
  readonly stack: string;
  readonly stage: string;
  readonly fqn: string;
  readonly row: PersistedState;
};

/** Every row the state store holds for the named stacks, on every stage or only on `stage`. */
export const storedRows = Effect.fnUntraced(function* ({
  context,
  stacks,
  stage,
}: {
  readonly context: Context.Context<State>;
  readonly stacks: ReadonlyArray<string>;
  readonly stage: Option.Option<string>;
}) {
  const state: StateService = yield* Context.get(context, State);

  const rows = yield* Effect.forEach(
    stacks,
    (stack) =>
      Effect.gen(function* () {
        const stages = yield* state.listStages(stack);

        const wanted = Option.match(stage, {
          onNone: () => stages,
          onSome: (only) => Array.filter(stages, (candidate) => candidate === only),
        });

        return yield* Effect.forEach(
          wanted,
          (onStage) =>
            Effect.gen(function* () {
              const fqns = yield* state.list({ stack, stage: onStage });

              const read = yield* Effect.forEach(
                fqns,
                (fqn) =>
                  Effect.map(state.get({ stack, stage: onStage, fqn }), (row) =>
                    Option.map(Option.fromNullishOr(row), (stored): StoredRow => ({
                      stack,
                      stage: onStage,
                      fqn,
                      row: stored,
                    })),
                  ),
                { concurrency: 8 },
              );

              return Array.getSomes(read);
            }),
          { concurrency: 1 },
        );
      }),
    { concurrency: 1 },
  ).pipe(Effect.catchTag("StateStoreError", stateIncomplete));

  return Array.flatten(Array.flatten(rows));
});

/** A stage given on the command line, read back through the catalogue, or the refusal that names the known ones. */
export const knownOrRefused = ({
  command,
  stage,
  stacks,
}: {
  readonly command: string;
  readonly stage: string;
  readonly stacks: ReadonlyArray<OwnedStack>;
}) =>
  Option.match(knownStage({ stage, stacks }), {
    onSome: (known) => Effect.succeed(known),
    onNone: () =>
      userError(
        `${command}: no stack deploys on stage "${stage}". Stages: ${Array.join(knownStages(stacks), ", ")}, or a run stage, t and five base36 characters.`,
      )(stage),
  });

/** The lists every census reads. */
export type Catalogue = {
  readonly stacks: ReadonlyArray<OwnedStack>;
  /** Names in the account that start like ours and are another project's, printed as not ours. */
  readonly notOurs: ReadonlyArray<NotOurs>;
  /** Sending subdomains in the account that are another project's, by zone and domain, printed as not ours. */
  readonly notOursSending: ReadonlyArray<NotOursSending>;
};
