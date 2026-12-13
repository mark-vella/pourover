import * as Array from "effect/Array";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as String from "effect/String";

import * as AccountListing from "./AccountListing.ts";
import * as OwnedName from "./OwnedName.ts";

/** One row a destroy plan would delete: its type and the attributes its provider's delete reads. */
export type DeleteTarget = {
  readonly fqn: string;
  readonly type: string;
  readonly attributes: Readonly<globalThis.Record<string, unknown>> | undefined;
};

/**
 * Ownership verification rule for each resource type a stack deploys.
 *
 * The provider's delete acts on a key its row stores (`deleteKeys` in `AccountListing.ts`), in the account the row
 * names, which must be the one the login lists (`accountId` for Cloudflare, `organization` for PlanetScale), and a
 * delete that acts on more than its key is checked on each key it acts on:
 * - `name`: the key is Alchemy's generated name, read back by the name parser. A Worker's delete acts instead on the
 *   script its `versionOf` or `previewOf` names, or in the dispatch namespace its `namespace` names
 *   (`@alchemy.run/cloudflare/src/Workers/WorkerProvider.ts:5605-5688`): each script must parse back too, and a row
 *   naming a dispatch namespace, which no stack of ours deploys, is refused.
 * - `id`: the key is an id, so the row's own name must parse, and the object the account lists under that id must carry
 *   a name that parses; an id the account does not list deletes nothing in that account. The account's list leaves some
 *   objects out (`docs/guides/database.md` section 4 names them), so this holds only for what it lists.
 * - `workflow`: the key is the Workflow's name, `<script>-<class>-<hash>`, whose script must parse as a Worker of ours.
 * - `sending`: the key is the subdomain's id; the object the account lists under it must be the one the row names, and
 *   not one `notOursSending` lists.
 * - `grants`: `Pourover.AuthRuntimeGrants` revokes only its recorded grants of the role `roleId`
 *   (`apps/backend/src/auth/AuthRuntimeGrants.ts:431`), read as a role's id.
 * - `backfill`: the Domain backfill's delete terminates its run, an instance of the Workflow `workflowName`
 *   (`@alchemy.run/domain/src/Cloudflare/Backfill.ts:353-368`), so the Workflow the account lists by that name must be
 *   hosted by a Worker of ours; a Workflow the account does not list has no run to stop.
 * - `nothing`: the delete touches no object in an account: a value kept only in state (`alchemy/src/Random.ts`) and
 *   migration files on disk.
 *
 * A type not listed here is refused, so a stack that adds one is torn down only once its owner can be read.
 * `apps/infra/test/node/owned-names.test.ts` fails when a deployed stack declares such a type.
 */
export const ownershipRules = {
  "Cloudflare.Worker": "name",
  "Cloudflare.R2.Bucket": "name",
  "Planetscale.PostgresDatabase": "name",
  "Planetscale.PostgresBranch": "name",
  "Cloudflare.Hyperdrive": "id",
  "Cloudflare.KV.Namespace": "id",
  "Cloudflare.Access.Application": "id",
  "Planetscale.PostgresRole": "id",
  "Cloudflare.Workflow": "workflow",
  "Cloudflare.Email.SendingSubdomain": "sending",
  "Pourover.AuthRuntimeGrants": "grants",
  "Cloudflare.Domain.Backfill": "backfill",
  "Alchemy.Random": "nothing",
  "Drizzle.Schema": "nothing",
} as const;

type Rule = "name" | "id" | "workflow" | "sending" | "grants" | "backfill" | "nothing";

const rules: Readonly<globalThis.Record<string, Rule>> = ownershipRules;

/** Whether `name`, a generated name of `type`, is `stack`'s on `stage`. */
const isOurs = (input: {
  readonly type: OwnedName.NamedType;
  readonly name: string;
  readonly stack: string;
  readonly stage: string;
  readonly stacks: ReadonlyArray<OwnedName.OwnedStack>;
}) =>
  OwnedName.Attribution.$match(OwnedName.parseOwnedName({ type: input.type, name: input.name, stacks: input.stacks }), {
    Owned: (owned) =>
      owned.stack === input.stack && owned.stage === OwnedName.sanitize({ type: input.type, text: input.stage }),
    Foreign: () => false,
    Unattributed: () => false,
  });

const isNamedType = (type: string): type is OwnedName.NamedType =>
  Array.some(OwnedName.namedTypes, (named) => named === type);

/** The account a row's delete acts in, when it names one the login does not list. */
const otherAccount = (input: {
  readonly type: string;
  readonly attributes: Readonly<globalThis.Record<string, unknown>>;
  readonly logins: AccountListing.Logins;
}) =>
  Array.getSomes([
    Function.pipe(
      AccountListing.textOf(input.attributes, "accountId"),
      Option.filter(
        (account) => String.startsWith(input.type, "Cloudflare.") && account !== input.logins.cloudflareAccount,
      ),
      Option.map((account) => `Cloudflare account ${account}, not ${input.logins.cloudflareAccount}`),
    ),
    Function.pipe(
      AccountListing.textOf(input.attributes, "organization"),
      Option.filter(
        (organization) =>
          String.startsWith(input.type, "Planetscale.") && organization !== input.logins.planetscaleOrganization,
      ),
      Option.map(
        (organization) => `PlanetScale organization ${organization}, not ${input.logins.planetscaleOrganization}`,
      ),
    ),
  ]);

/**
 * Lists rows a destroy of `stack` on `stage` must not delete, one line each.
 *
 * Reports any row whose object the name parser does not give to that stack and stage, by the key its provider's delete
 * acts on, or of a type whose owner cannot be read. A row with no attributes, whose create never answered, is deleted
 * by the name Alchemy generates from the row itself (`alchemy/src/PhysicalName.ts:59-98`), which is this stack's, so it
 * passes. `listing` is the account as the census's scan reads it, and `logins` the accounts that scan reached.
 */
export const foreignTargets = (input: {
  readonly stack: string;
  readonly stage: string;
  readonly targets: ReadonlyArray<DeleteTarget>;
  readonly listing: ReadonlyArray<AccountListing.CloudObject>;
  readonly logins: AccountListing.Logins;
  readonly stacks: ReadonlyArray<OwnedName.OwnedStack>;
  readonly notOursSending: ReadonlyArray<OwnedName.NotOursSending>;
}): ReadonlyArray<string> =>
  Array.flatMap(input.targets, (target) => {
    const where = `${input.stack}/${input.stage} ${target.fqn}: ${target.type}`;

    const ours = (named: OwnedName.NamedType, name: string) =>
      isOurs({ type: named, name, stack: input.stack, stage: input.stage, stacks: input.stacks });

    const stored = target.attributes ?? {};
    const empty = Array.isReadonlyArrayEmpty(Record.keys(stored));
    const maybeKey = AccountListing.deleteKeyOf({ type: target.type, attributes: stored });

    // The object the account lists under a row's key, if it lists one.
    const listedAs = (listedType: string, wanted: string) =>
      Array.findFirst(input.listing, (object) => object.type === listedType && Option.contains(object.key, wanted));

    const notParsing = (name: string) => [`${where} ${name} does not parse back to ${input.stack} on ${input.stage}`];

    const noKey = [`${where} stores no key its delete can be checked by`];

    const maybeRule = Record.get(rules, target.type);

    if (Option.isNone(maybeRule)) {
      return [`${where} is a type the teardown cannot read the owner of`];
    }

    if (maybeRule.value === "nothing" || empty) {
      return [];
    }

    const elsewhere = otherAccount({ type: target.type, attributes: stored, logins: input.logins });

    if (Array.isReadonlyArrayNonEmpty(elsewhere)) {
      return Array.map(elsewhere, (account) => `${where} is deleted in ${account}, the one this login lists`);
    }

    if (maybeRule.value === "name") {
      const parent = Function.pipe(
        ["versionOf", "previewOf"],
        Array.flatMap((field) =>
          target.type === "Cloudflare.Worker"
            ? Array.fromOption(Option.map(AccountListing.textOf(stored, field), (script) => ({ field, script })))
            : [],
        ),
        Array.filter((entry) => !ours("Cloudflare.Worker", entry.script)),
        Array.map(
          (entry) =>
            `${where} acts on ${entry.field} ${entry.script}, which does not parse back to ${input.stack} on ${input.stage}`,
        ),
      );

      const dispatch = Function.pipe(
        target.type === "Cloudflare.Worker" ? AccountListing.textOf(stored, "namespace") : Option.none(),
        Option.map((namespace) => [
          `${where} is deleted from dispatch namespace ${namespace}, which no stack of ours deploys`,
        ]),
        Option.getOrElse(() => []),
      );

      const own = Option.match(maybeKey, {
        onNone: () => noKey,
        onSome: (name) => (isNamedType(target.type) && ours(target.type, name) ? [] : notParsing(name)),
      });

      return [...own, ...parent, ...dispatch];
    }

    if (maybeRule.value === "backfill") {
      return Option.match(AccountListing.textOf(stored, "workflowName"), {
        onNone: () => noKey,
        onSome: (name) =>
          Option.match(listedAs("Cloudflare.Workflow", name), {
            onNone: () => [],
            onSome: (workflow) =>
              Option.exists(workflow.host, (host) => ours("Cloudflare.Worker", host))
                ? []
                : [
                    `${where} stops a run of Workflow ${name}, whose script does not parse back to ${input.stack} on ${input.stage}`,
                  ],
          }),
      });
    }

    if (maybeRule.value === "id") {
      const maybeName = Result.match(AccountListing.toCloudObject({ type: target.type, attributes: stored }), {
        onFailure: () => Option.none<string>(),
        onSuccess: (object) => Option.some(object.name),
      });

      return Option.match(
        Option.zipWith(maybeKey, maybeName, (id, named) => ({ id, named })),
        {
          onNone: () => noKey,
          onSome: (entry) => {
            const targetType = target.type;

            if (!isNamedType(targetType) || !ours(targetType, entry.named)) {
              return notParsing(entry.named);
            }

            return Option.match(listedAs(targetType, entry.id), {
              onNone: () => [],
              onSome: (object) =>
                ours(targetType, object.name)
                  ? []
                  : [
                      `${where} ${entry.id} is ${object.name} in the account, which does not parse back to ${input.stack} on ${input.stage}`,
                    ],
            });
          },
        },
      );
    }

    if (maybeRule.value === "workflow") {
      const maybeScript = AccountListing.textOf(stored, "scriptName");

      return Option.match(
        Option.zipWith(maybeKey, maybeScript, (name, host) => ({ name, host })),
        {
          onNone: () => noKey,
          onSome: (entry) =>
            ours("Cloudflare.Worker", entry.host) && String.startsWith(entry.name, `${entry.host}-`)
              ? []
              : [
                  `${where} ${entry.name} of script ${entry.host} does not parse back to ${input.stack} on ${input.stage}`,
                ],
        },
      );
    }

    if (maybeRule.value === "sending") {
      const maybeRow = Result.getSuccess(AccountListing.toCloudObject({ type: target.type, attributes: stored }));

      return Option.match(
        Option.zipWith(maybeKey, maybeRow, (id, named) => ({ id, named })),
        {
          onNone: () => noKey,
          onSome: (entry) =>
            Option.match(listedAs(target.type, entry.id), {
              onNone: () => [],
              onSome: (object) => {
                const zone = Option.getOrElse(object.zone, () => "");
                const same = object.name === entry.named.name && Option.contains(entry.named.zone, zone);

                const listedOthers = Option.isSome(
                  OwnedName.listedNotOursSending({ zone, name: object.name, notOursSending: input.notOursSending }),
                );

                return same && !listedOthers
                  ? []
                  : [
                      `${where} ${entry.id} is ${object.name} on zone ${zone} in the account, not the subdomain its row names`,
                    ];
              },
            }),
        },
      );
    }

    // `grants`: the role whose grants the delete revokes.
    const maybeRole = Function.pipe(Record.get(stored, "roleId"), Option.filter(Predicate.isString));

    return Option.match(maybeRole, {
      onNone: () => noKey,
      onSome: (id) =>
        Option.match(listedAs("Planetscale.PostgresRole", id), {
          onNone: () => [],
          onSome: (object) =>
            ours("Planetscale.PostgresRole", object.name)
              ? []
              : [
                  `${where} revokes grants of role ${object.name}, which does not parse back to ${input.stack} on ${input.stage}`,
                ],
        }),
    });
  });
