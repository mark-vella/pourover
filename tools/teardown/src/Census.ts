import {
  type PersistedState,
  State,
  type StateService,
  type StateStoreError,
  isActionState,
  isResourceState,
} from "alchemy/State";
import type { ResourceState } from "alchemy/State/ResourceState";
import { base32 } from "alchemy/Util/base32";
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import type * as Types from "effect/Types";

import { AccountListing, CensusIncomplete, type CloudObject } from "./AccountListing.ts";
import {
  Attribution,
  type CloudType,
  type NamedType,
  type NotOurs,
  type NotOursSending,
  type OwnedStack,
  type RowType,
  couldBeGenerated,
  isHosted,
  isOwnStackName,
  isRowType,
  listedNotOurs,
  listedNotOursSending,
  parseHostedName,
  parseOwnedName,
  sanitize,
} from "./OwnedName.ts";

/** A sending subdomain as its state row names it: its zone and its domain. */
type SendingDomain = { readonly zone: string; readonly name: string };

/**
 * A state row: Alchemy believes this resource is deployed. `instance` is the name suffix of a resource row, and `None`
 * for an action row, which names no cloud object. `sending` is the sending subdomain a row of that type names.
 */
type StateRow = {
  readonly stack: string;
  readonly stage: string;
  readonly fqn: string;
  readonly instance: Option.Option<string>;
  readonly sending: Option.Option<SendingDomain>;
};

export type Leftover = Data.TaggedEnum<{
  /** A cloud object of ours on a stage that must not stand, or one no state row accounts for. */
  Cloud: {
    readonly type: CloudType;
    readonly name: string;
    readonly stack: string;
    readonly stage: string;
    readonly id: string;
    readonly why: "stage-not-standing" | "no-state-row" | "stage-must-be-empty";
  };
  /** A state row on a stage that must not stand, or of a stack of ours the catalogue does not list. */
  Row: {
    readonly stack: string;
    readonly stage: string;
    readonly fqn: string;
    readonly why: "stage-not-standing" | "stack-not-catalogued" | "stage-must-be-empty";
  };
  /**
   * An object whose owner the census cannot read, so its stage is unknown: a name that starts like ours and does not
   * parse back, or a sending subdomain no state row of ours names, that no not-ours list names.
   */
  Unattributed: {
    readonly type: CloudType;
    readonly name: string;
    readonly why: "looks-ours" | "listed-but-generated" | "no-row-names-it" | "no-row-on-mail-zone";
  };
}>;

export const Leftover = Data.taggedEnum<Leftover>();

/** A cloud object of ours on a standing stage, with the state row that accounts for it. */
type Standing = { readonly type: CloudType; readonly name: string; readonly stack: string; readonly stage: string };

/**
 * A PlanetScale database of ours on a stage that stands, such as `prod`'s, with its deletion flag as the scan read it.
 * The census reports one whichever way it is sorted, so a census after any ending of `teardown prod` says whether the
 * guard is on, and one that is off fails it.
 */
export type GuardedDatabase = {
  readonly stack: string;
  readonly stage: string;
  readonly name: string;
  readonly organization: string;
  readonly on: boolean;
};

export type CensusReport = {
  readonly standing: ReadonlyArray<Standing>;
  readonly databases: ReadonlyArray<GuardedDatabase>;
  readonly leftovers: ReadonlyArray<Leftover>;
  /** Stacks in the state store that are not this repository's, such as another project's on the same account. */
  readonly foreignStacks: ReadonlyArray<string>;
  /** Objects the census could not attribute that a not-ours list names as another project's, with its reason. */
  readonly listed: ReadonlyArray<Listed>;
};

type Listed = { readonly type: CloudType; readonly name: string; readonly reason: string };

/** Where one cloud object goes in the report. */
type Sorted = Data.TaggedEnum<{
  Stands: { readonly object: Standing };
  Left: { readonly leftover: Leftover };
  NotOurs: { readonly object: Listed };
}>;

const Sorted = Data.taggedEnum<Sorted>();

type Owned = Types.ExtractTag<Attribution, "Owned">;

type Scope = {
  readonly stacks: ReadonlyArray<OwnedStack>;
  readonly notOurs: ReadonlyArray<NotOurs>;
  readonly notOursSending: ReadonlyArray<NotOursSending>;
  /**
   * Only this stage, as Alchemy names it (`knownStage`), which must be empty; otherwise every stage, where only standing
   * stages may hold anything.
   */
  readonly stage: Option.Option<string>;
  /** `MAIL_ZONE_ID`, where our sending subdomain is, when the shell sets it. */
  readonly mailZone: Option.Option<string>;
};

type NamedOrHosted = Exclude<CloudType, RowType>;

const typeOfName = (type: NamedOrHosted): NamedType => (isHosted(type) ? "Cloudflare.Worker" : type);

const attribute = (object: CloudObject, type: NamedOrHosted, stacks: ReadonlyArray<OwnedStack>) =>
  isHosted(type) ? parseHostedName({ host: object.host, stacks }) : parseOwnedName({ type, name: object.name, stacks });

// Alchemy's instance suffix is the base32 of the row's hex instance id (`alchemy/src/PhysicalName.ts:74-75`).
const instanceSuffix = (instanceId: string) =>
  Result.map(Hex.decode(instanceId), (bytes) => String.slice(0, 16)(base32(bytes)));

const sameStage = (type: NamedOrHosted, stage: string, spelled: string) =>
  sanitize({ type: typeOfName(type), text: stage }) === spelled;

const isStanding = (stacks: ReadonlyArray<OwnedStack>, type: NamedOrHosted, owned: Owned) =>
  Array.some(
    stacks,
    (stack) =>
      stack.name === owned.stack && Array.some(stack.standingStages, (stage) => sameStage(type, stage, owned.stage)),
  );

const hasRow = (rows: ReadonlyArray<StateRow>, type: NamedOrHosted, owned: Owned) =>
  Array.some(
    rows,
    (row) =>
      row.stack === owned.stack &&
      row.fqn === owned.id &&
      Option.contains(row.instance, owned.instance) &&
      sameStage(type, row.stage, owned.stage),
  );

/** Sorts the account into what may stand and what is left over. It reads nothing, so the CLI tests reach every rule. */
const assess = ({
  objects,
  rows,
  stacks,
  notOurs,
  notOursSending,
  stage,
  mailZone,
}: Scope & { readonly objects: ReadonlyArray<CloudObject>; readonly rows: ReadonlyArray<StateRow> }) => {
  const inScope = (type: NamedOrHosted, owned: Owned) =>
    Option.match(stage, { onNone: () => true, onSome: (only) => sameStage(type, only, owned.stage) });

  const left = (leftover: Leftover) => [Sorted.Left({ leftover })];

  const unattributed = ({
    object,
    type,
    why,
    entry,
  }: {
    readonly object: CloudObject;
    readonly type: CloudType;
    readonly why: Types.ExtractTag<Leftover, "Unattributed">["why"];
    readonly entry: Option.Option<{ readonly reason: string }>;
  }) =>
    Option.match(entry, {
      onNone: () => left(Leftover.Unattributed({ type, name: object.name, why })),
      onSome: ({ reason }) => [Sorted.NotOurs({ object: { type, name: object.name, reason } })],
    });

  // A hosted object is another project's when its host Worker is. A name Alchemy could have generated, or a host the
  // census cannot read, may be one of ours, so no entry can list it; one an entry names anyway is reported as such,
  // because no edit to the list can clear it.
  const unattributedByName = (object: CloudObject, type: NamedOrHosted) => {
    const named = isHosted(type) ? object.host : Option.some(object.name);
    const entry = Option.flatMap(named, (name) => listedNotOurs({ name, notOurs }));
    const generated = Option.exists(named, (name) => couldBeGenerated({ type: typeOfName(type), name }));

    return generated && Option.isSome(entry)
      ? left(Leftover.Unattributed({ type, name: object.name, why: "listed-but-generated" }))
      : unattributed({ object, type, why: "looks-ours", entry: generated ? Option.none() : entry });
  };

  const byName = (object: CloudObject, type: NamedOrHosted): ReadonlyArray<Sorted> =>
    Attribution.$match(attribute(object, type, stacks), {
      Foreign: () => [],
      Unattributed: () => unattributedByName(object, type),
      Owned: (owned) => {
        if (!inScope(type, owned)) {
          return [];
        }

        const cloud = { type, name: object.name, stack: owned.stack, stage: owned.stage };

        if (Option.isSome(stage)) {
          return left(Leftover.Cloud({ ...cloud, id: owned.id, why: "stage-must-be-empty" }));
        }

        if (!isStanding(stacks, type, owned)) {
          return left(Leftover.Cloud({ ...cloud, id: owned.id, why: "stage-not-standing" }));
        }

        return hasRow(rows, type, owned)
          ? [Sorted.Stands({ object: cloud })]
          : left(Leftover.Cloud({ ...cloud, id: owned.id, why: "no-state-row" }));
      },
    });

  // A type with no generated name is ours only when a state row of ours names it, on that row's stage. One no row
  // names cannot be told apart from another project's, so it is reported unless `notOursSending` names its zone and
  // domain exactly; the census refuses that list when an entry names the mail zone or domain (`sendingListProblems`).
  const byRow = (object: CloudObject, type: RowType): ReadonlyArray<Sorted> => {
    const naming = Array.findFirst(rows, (row) =>
      Option.exists(row.sending, ({ zone, name }) => name === object.name && Option.contains(object.zone, zone)),
    );

    const onMailZone = Option.exists(object.zone, (zone) => Option.contains(mailZone, zone));

    return Option.match(naming, {
      onNone: () =>
        onMailZone
          ? left(Leftover.Unattributed({ type, name: object.name, why: "no-row-on-mail-zone" }))
          : unattributed({
              object,
              type,
              why: "no-row-names-it",
              entry: Option.flatMap(object.zone, (zone) =>
                listedNotOursSending({ zone, name: object.name, notOursSending }),
              ),
            }),
      onSome: (row) => {
        const cloud = { type, name: object.name, stack: row.stack, stage: row.stage };

        if (Option.isSome(stage)) {
          return row.stage === stage.value
            ? left(Leftover.Cloud({ ...cloud, id: row.fqn, why: "stage-must-be-empty" }))
            : [];
        }

        const standingHere = Array.some(
          stacks,
          ({ name, standingStages }) => name === row.stack && Array.contains(standingStages, row.stage),
        );

        return standingHere
          ? [Sorted.Stands({ object: cloud })]
          : left(Leftover.Cloud({ ...cloud, id: row.fqn, why: "stage-not-standing" }));
      },
    });
  };

  const sort = (object: CloudObject) => {
    const { type } = object;

    return isRowType(type) ? byRow(object, type) : byName(object, type);
  };

  const sorted = Array.flatMap(objects, sort);

  const databases = Array.flatMap(objects, (object): ReadonlyArray<GuardedDatabase> => {
    const { type } = object;

    if (type !== "Planetscale.PostgresDatabase") {
      return [];
    }

    const attributed = parseOwnedName({ type, name: object.name, stacks });

    return Option.match(object.protection, {
      onNone: () => [],
      onSome: ({ on, organization }) =>
        Attribution.$is("Owned")(attributed) && inScope(type, attributed) && isStanding(stacks, type, attributed)
          ? [{ stack: attributed.stack, stage: attributed.stage, name: object.name, organization, on }]
          : [],
    });
  });

  const standing = Array.flatMap(sorted, (one) =>
    Sorted.$match(one, { Stands: ({ object }) => [object], Left: () => [], NotOurs: () => [] }),
  );

  const cloudLeftovers = Array.flatMap(sorted, (one) =>
    Sorted.$match(one, { Stands: () => [], Left: ({ leftover }) => [leftover], NotOurs: () => [] }),
  );

  const listed = Array.flatMap(sorted, (one) =>
    Sorted.$match(one, { Stands: () => [], Left: () => [], NotOurs: ({ object }) => [object] }),
  );

  // A row's stage is stored as Alchemy names it, the form `stage` is given in, so the two compare as written.
  const rowWhy = (row: StateRow): Option.Option<Types.ExtractTag<Leftover, "Row">["why"]> => {
    const catalogued = Array.findFirst(stacks, (stack) => stack.name === row.stack);

    return Option.match(stage, {
      onSome: (only) => (row.stage === only ? Option.some("stage-must-be-empty") : Option.none()),
      onNone: () =>
        Option.match(catalogued, {
          onNone: () => Option.some("stack-not-catalogued"),
          onSome: ({ standingStages }) =>
            Array.contains(standingStages, row.stage) ? Option.none() : Option.some("stage-not-standing"),
        }),
    });
  };

  const rowLeftovers = Array.flatMap(rows, (row) =>
    Array.fromOption(
      Option.map(rowWhy(row), (why) => Leftover.Row({ stack: row.stack, stage: row.stage, fqn: row.fqn, why })),
    ),
  );

  return { standing, databases, leftovers: [...cloudLeftovers, ...rowLeftovers], listed };
};

export type CensusService = {
  /**
   * Lists this repository's objects in the account and its state rows, and sorts them. Every call is a list or a read,
   * so nothing in the account is created, changed or deleted.
   */
  readonly take: (scope: Scope) => Effect.Effect<CensusReport, CensusIncomplete>;
};

const unreadableRow = ({
  stack,
  stage,
  fqn,
}: {
  readonly stack: string;
  readonly stage: string;
  readonly fqn: string;
}) =>
  CensusIncomplete.make({
    failures: [{ source: "state", message: `${stack}/${stage} ${fqn}: a state row the census cannot read` }],
  });

// What a sending subdomain's row holds: its attributes once created, its props before (`SendingSubdomainProps` and
// `SendingSubdomainAttributes` in `@alchemy.run/cloudflare/src/Email/SendingSubdomain.ts`).
const SendingRow = Schema.Struct({ zoneId: Schema.NonEmptyString, name: Schema.NonEmptyString });

// A row this shape cannot read names nothing, so the subdomain it would name is reported as unattributed.
const sendingOf = (row: ResourceState): Option.Option<SendingDomain> =>
  row.resourceType === "Cloudflare.Email.SendingSubdomain"
    ? Option.map(Schema.decodeUnknownOption(SendingRow)(row.attr ?? row.props), ({ zoneId, name }) => ({
        zone: zoneId,
        name,
      }))
    : Option.none();

/**
 * Reads one state row with Alchemy's own guards (`alchemy/src/State/State.ts:14-18`). A row that vanished since its
 * stage was listed is gone; an action row names no cloud object; a resource row whose instance id does not decode
 * fails the census, because the object it accounts for cannot be told apart from an orphan.
 */
const toRow = ({
  stack,
  stage,
  fqn,
  row,
}: {
  readonly stack: string;
  readonly stage: string;
  readonly fqn: string;
  readonly row: PersistedState | undefined;
}): Effect.Effect<Option.Option<StateRow>, CensusIncomplete> => {
  if (row === undefined) {
    return Effect.succeedNone;
  }

  if (isActionState(row)) {
    return Effect.succeedSome({ stack, stage, fqn, instance: Option.none(), sending: Option.none() });
  }

  return isResourceState(row)
    ? Result.match(instanceSuffix(row.instanceId), {
        onFailure: () => Effect.fail(unreadableRow({ stack, stage, fqn })),
        onSuccess: (instance) =>
          Effect.succeedSome({ stack, stage, fqn, instance: Option.some(instance), sending: sendingOf(row) }),
      })
    : Effect.fail(unreadableRow({ stack, stage, fqn }));
};

/**
 * What `alchemy state bootstrap` does to the account, for the action Alchemy asks for; both actions name that command
 * (`alchemy/src/State/Provisioning.ts:39-52`). It deploys a store no account serves, and redeploys a served store that
 * is out of date, through `deployStateStore` (`@alchemy.run/cloudflare/src/StateStore/State.ts:250-277`). The store is
 * the account's: every stack that keeps its state there reads it.
 */
const bootstrapDoes = {
  bootstrap: "deploys the account's shared state store",
  upgrade: "upgrades the account's shared state store in place",
} as const;

/** The step that clears a store Alchemy says must be bootstrapped or upgraded, and what that step writes. */
export const bootstrapAdvice = ({
  action,
  command,
}: {
  readonly action: keyof typeof bootstrapDoes;
  readonly command: string;
}) =>
  `run \`${command}\` with the same --profile as the census, which ${bootstrapDoes[action]}, then run the census again. The census itself changes nothing in the account`;

/**
 * What a state store error says, and what clears it. A store that must be bootstrapped or upgraded names the command
 * that does it (`alchemy/src/State/State.ts:28-29`). Alchemy's own message ends with advice the census cannot follow,
 * "Run '<command> --profile <your-ci-profile>' first, or pass --yes." (`alchemy/src/State/Provisioning.ts:49`), so that
 * sentence is cut and the census names the command, what it writes, and its own next step.
 */
export const storeProblem = ({ message, requires }: StateStoreError) =>
  requires === undefined
    ? { problem: message, action: Option.none<string>() }
    : {
        problem: Option.match(String.indexOf(". Run '")(message), {
          onNone: () => message,
          onSome: (cut) => String.slice(0, cut + 1)(message),
        }),
        action: Option.some(bootstrapAdvice(requires)),
      };

const stateFailed = (error: StateStoreError) => {
  const { problem, action } = storeProblem(error);

  return CensusIncomplete.make({
    failures: [
      {
        source: "state",
        message: Option.match(action, { onNone: () => problem, onSome: (next) => `${problem} To clear it, ${next}.` }),
      },
    ],
  });
};

export class Census extends Context.Service<Census, CensusService>()("@pourover/teardown/Census", {
  make: Effect.gen(function* () {
    const listing = yield* AccountListing;
    const resolveState = yield* State;

    const rowsOf = Effect.fnUntraced(function* (state: StateService, stack: string) {
      const stages = yield* state.listStages(stack).pipe(Effect.mapError(stateFailed));

      const rows = yield* Effect.forEach(
        stages,
        (stage) =>
          Effect.gen(function* () {
            const fqns = yield* state.list({ stack, stage }).pipe(Effect.mapError(stateFailed));

            return yield* Effect.forEach(
              fqns,
              (fqn) =>
                state.get({ stack, stage, fqn }).pipe(
                  Effect.mapError(stateFailed),
                  Effect.flatMap((row) => toRow({ stack, stage, fqn, row })),
                ),
              { concurrency: 8 },
            );
          }),
        { concurrency: 1 },
      );

      return Array.getSomes(Array.flatten(rows));
    });

    const take = Effect.fn("Census.take")(function* (scope: Scope) {
      const { objects } = yield* listing.list;
      const state = yield* resolveState;
      const names = yield* state.listStacks().pipe(Effect.mapError(stateFailed));

      const isOwn = (name: string) => isOwnStackName({ name, stacks: scope.stacks });
      const ownStacks = Array.filter(names, isOwn);
      const foreignStacks = Array.filter(names, (name) => !isOwn(name));

      const rows = yield* Effect.forEach(ownStacks, (stack) => rowsOf(state, stack), { concurrency: 1 });

      return { ...assess({ ...scope, objects, rows: Array.flatten(rows) }), foreignStacks };
    });

    return { take };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
