import * as Array from "effect/Array";
import * as Data from "effect/Data";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import * as String from "effect/String";

/**
 * How Alchemy spells a generated name for one resource type: `<stack>-<id>-<stage>-<16 base32>`, with every character
 * outside `[a-zA-Z0-9-]` turned into `-`, lowercased for some types, and cut with a hash past `maxLength`
 * (`alchemy/src/PhysicalName.ts:59-98`).
 */
type NameRule = { readonly lowercase: boolean; readonly maxLength: number };

/** The resource types whose cloud name Alchemy generates, each with the rule its provider passes. */
export const nameRules = {
  // `@alchemy.run/cloudflare/src/Workers/WorkerName.ts:4-10`
  "Cloudflare.Worker": { lowercase: true, maxLength: 54 },
  // `@alchemy.run/cloudflare/src/Hyperdrive/Connection.ts:550`, the default `maxLength` of 64
  "Cloudflare.Hyperdrive": { lowercase: true, maxLength: 64 },
  // `@alchemy.run/cloudflare/src/KV/Namespace.ts:344`
  "Cloudflare.KV.Namespace": { lowercase: false, maxLength: 64 },
  // `@alchemy.run/cloudflare/src/R2/Bucket.ts:753-759`
  "Cloudflare.R2.Bucket": { lowercase: true, maxLength: 63 },
  // `@alchemy.run/cloudflare/src/Access/Application.ts:904-908`
  "Cloudflare.Access.Application": { lowercase: false, maxLength: 64 },
  // `@alchemy.run/planetscale/src/Postgres/PostgresDatabase.ts:507`
  "Planetscale.PostgresDatabase": { lowercase: true, maxLength: 63 },
  // `@alchemy.run/planetscale/src/Branch.ts:161`
  "Planetscale.PostgresBranch": { lowercase: true, maxLength: 63 },
  // `@alchemy.run/planetscale/src/Postgres/PostgresRole.ts:480-483`
  "Planetscale.PostgresRole": { lowercase: true, maxLength: 63 },
} satisfies globalThis.Record<string, NameRule>;

export type NamedType = keyof typeof nameRules;

export const namedTypes = Record.keys(nameRules);

/**
 * Cloud objects named after the Worker script that hosts them, not by Alchemy's generator: a Workflow is
 * `<script>-<class>-<hash>` (`@alchemy.run/cloudflare/src/Workflows/WorkflowName.ts:26-34`), and Cloudflare names a
 * Durable Object namespace after its script and class.
 */
export const hostedTypes = ["Cloudflare.Workflow", "Cloudflare.DurableObjectNamespace"] as const;

type HostedType = (typeof hostedTypes)[number];

/**
 * Cloud objects whose name no generator of ours makes and which carry no mark of their owner, so only a state row of
 * ours can say whose one is. A sending subdomain is named after `MAIL_FROM`'s domain
 * (`apps/infra/src/MailSendingSubdomain.ts`), and "sending subdomains carry no ownership markers"
 * (`@alchemy.run/cloudflare/src/Email/SendingSubdomain.ts:90`).
 */
export const rowTypes = ["Cloudflare.Email.SendingSubdomain"] as const;

export type RowType = (typeof rowTypes)[number];

export type CloudType = NamedType | HostedType | RowType;

export const isHosted = (type: CloudType): type is HostedType => Array.contains(hostedTypes, type);

export const isRowType = (type: CloudType): type is RowType => Array.contains(rowTypes, type);

/**
 * A cloud name in the account that is another project's although it starts like ours, with the reason it is known to
 * be: an exact `name`, or every name that starts with a `prefix`, compared as the provider spells it. The census prints
 * a listed object as not ours and does not fail on it. It reads the list only for a Worker, a bucket, a namespace or
 * another type with a generated name that it could not attribute, and only when Alchemy could not have generated that
 * name ({@link couldBeGenerated}); a Workflow or Durable Object namespace is matched by the name of the Worker that hosts
 * it, under the same rule. It never reads the list for a sending subdomain.
 */
export type NotOurs = { readonly match: "name" | "prefix"; readonly text: string; readonly reason: string };

/** The entry that says `name` is another project's, if one does. */
export const listedNotOurs = ({ name, notOurs }: { readonly name: string; readonly notOurs: ReadonlyArray<NotOurs> }) =>
  Array.findFirst(notOurs, ({ match, text }) => (match === "name" ? name === text : String.startsWith(text)(name)));

/**
 * A sending subdomain in the account that is another project's: its zone id and its domain, both exact, and the reason
 * it is known to be. The census reads this list only for a sending subdomain no state row of ours names.
 */
export type NotOursSending = { readonly zone: string; readonly domain: string; readonly reason: string };

/** A domain as DNS compares it: lowercased, with one trailing dot removed, so `News.Example.` is `news.example`. */
const domainKey = (domain: string) => {
  const lowered = String.toLowerCase(domain);

  return String.endsWith(".")(lowered) ? String.slice(0, -1)(lowered) : lowered;
};

/** The entry that says the sending subdomain `name` on `zone` is another project's, if one does. */
export const listedNotOursSending = ({
  zone,
  name,
  notOursSending,
}: {
  readonly zone: string;
  readonly name: string;
  readonly notOursSending: ReadonlyArray<NotOursSending>;
}) => Array.findFirst(notOursSending, (entry) => entry.zone === zone && domainKey(entry.domain) === domainKey(name));

/**
 * Why the census cannot trust `notOursSending`, if it cannot. Our sending subdomain is on `MAIL_ZONE_ID` and named after
 * `MAIL_FROM`'s domain (`apps/infra/src/MailSendingSubdomain.ts`), so an entry that names either could hide one of
 * ours, and a census that does not know them cannot check the entries.
 */
export const sendingListProblems = ({
  notOursSending,
  mail,
}: {
  readonly notOursSending: ReadonlyArray<NotOursSending>;
  readonly mail: Option.Option<{ readonly zone: string; readonly domain: string }>;
}): ReadonlyArray<string> =>
  Array.isReadonlyArrayEmpty(notOursSending)
    ? []
    : Option.match(mail, {
        onNone: () => [
          "notOursSending has entries, and the census cannot check that none of them is yours without MAIL_ZONE_ID and MAIL_FROM: export both in this shell, as prod deploys with them. The census reads the shell, not apps/infra/.env",
        ],
        onSome: ({ zone, domain }) => [
          ...Function.pipe(
            notOursSending,
            Array.filter((entry) => entry.zone === zone),
            Array.map((entry) => `notOursSending names ${entry.domain} on zone ${entry.zone}, which is MAIL_ZONE_ID`),
          ),
          ...Function.pipe(
            notOursSending,
            Array.filter((entry) => domainKey(entry.domain) === domainKey(domain)),
            Array.map((entry) => `notOursSending names ${entry.domain}, the domain of MAIL_FROM`),
          ),
        ],
      });

/** One stack this repository deploys, the generated names it declares, and the stages that may stand. */
export type OwnedStack = {
  readonly name: string;
  readonly resources: ReadonlyArray<{ readonly type: NamedType; readonly id: string }>;
  /** Every stage the stack deploys on, as Alchemy names it, standing ones included. */
  readonly stages: ReadonlyArray<string>;
  /** Stages meant to stay deployed. An object of the stack on any other stage is left over. */
  readonly standingStages: ReadonlyArray<string>;
};

/** The stage the deployed-test wrapper mints for each run: `t` and five base36 characters. */
export const isRunStage = (stage: string) => /^t[0-9a-z]{5}$/u.test(stage);

/** What a cloud name says about its owner. */
export type Attribution = Data.TaggedEnum<{
  /** A name this repository generated: its stack, logical id, stage as spelled in the name, and instance suffix. */
  Owned: { readonly stack: string; readonly id: string; readonly stage: string; readonly instance: string };
  /**
   * Looks like one of ours but does not parse back, such as a name cut with a hash or a name of a stack the catalogue
   * does not list. Never deleted, always reported.
   */
  Unattributed: {};
  /** Another project's name. */
  Foreign: {};
}>;

export const Attribution = Data.taggedEnum<Attribution>();

const SUFFIX_LENGTH = 16;

// A dash and the instance suffix; or, in a cut name, the 8-character hash and the suffix (`alchemy/src/PhysicalName.ts:11`).
const UNCUT_TAIL = /-[a-z2-7]{16}$/u;

const CUT_TAIL = /[a-z2-7]{24}$/u;

/**
 * What every name of this repository starts with, lowercased: `pourover`, or a test stack's `pv`, letters or digits,
 * and a dash. A stack the catalogue lacks still matches, so its objects are reported rather than taken for another
 * project's.
 */
const OWN_PREFIX = /^(?:pourover|pv[a-z0-9]+-)/u;

const isBase32 = (text: string) => /^[a-z2-7]+$/u.test(text);

/**
 * Whether Alchemy could have generated `name` for `type`, for some stack, id and stage: it ends in a dash and the
 * 16-character instance suffix, or it was cut to the type's `maxLength` and ends in the 8-character hash and that suffix
 * (`alchemy/src/PhysicalName.ts:75-93`). A name of a stack the catalogue does not list, or a cut name, is such a name.
 */
export const couldBeGenerated = ({ type, name }: { readonly type: NamedType; readonly name: string }) =>
  UNCUT_TAIL.test(name) || (name.length === nameRules[type].maxLength && CUT_TAIL.test(name));

/** Alchemy's sanitizer for one rule (`alchemy/src/PhysicalName.ts:59-64`). */
export const sanitize = ({ type, text }: { readonly type: NamedType; readonly text: string }) =>
  nameRules[type].lowercase
    ? Function.pipe(text, String.toLowerCase, String.replaceAll(/[^a-z0-9-]/gu, "-"))
    : String.replaceAll(/[^a-zA-Z0-9-]/gu, "-")(text);

type Candidate = { readonly stack: string; readonly id: string; readonly prefix: string };

const candidatesOf = (type: NamedType, stacks: ReadonlyArray<OwnedStack>) =>
  Array.flatMap(stacks, (stack) =>
    Function.pipe(
      stack.resources,
      Array.filter((resource) => resource.type === type),
      Array.map((resource): Candidate => ({
        stack: stack.name,
        id: resource.id,
        prefix: sanitize({ type, text: `${stack.name}-${resource.id}-` }),
      })),
    ),
  );

const byLongestPrefix = Order.mapInput(Order.flip(Order.Number), (candidate: Candidate) => candidate.prefix.length);

const parseWith = (candidate: Candidate, name: string) => {
  const stageEnd = name.length - SUFFIX_LENGTH - 1;
  const stage = String.slice(candidate.prefix.length, stageEnd)(name);
  const instance = String.slice(stageEnd + 1)(name);

  const parses =
    String.startsWith(candidate.prefix)(name) &&
    String.isNonEmpty(stage) &&
    String.slice(stageEnd, stageEnd + 1)(name) === "-" &&
    isBase32(instance) &&
    instance.length === SUFFIX_LENGTH;

  return parses ? Option.some({ stack: candidate.stack, id: candidate.id, stage, instance }) : Option.none();
};

const looksOwned = (stacks: ReadonlyArray<OwnedStack>, name: string) => {
  const lowered = String.toLowerCase(name);

  return (
    OWN_PREFIX.test(lowered) ||
    Array.some(stacks, (stack) => String.startsWith(`${String.toLowerCase(stack.name)}-`)(lowered))
  );
};

/** A stack name in the state store that is this repository's, whether or not the catalogue lists it. */
export const isOwnStackName = ({
  name,
  stacks,
}: {
  readonly name: string;
  readonly stacks: ReadonlyArray<OwnedStack>;
}) => Array.some(stacks, (stack) => stack.name === name) || looksOwned(stacks, `${name}-`);

/**
 * Reads a generated name back into its stack, logical id and stage. Only a stack and id the catalogue declares can
 * match, and the longest declared prefix wins, so `Onboarding` never claims a name of `OnboardingQueue`. A name that
 * starts like ours and does not parse is `Unattributed`; any other is `Foreign`.
 */
export const parseOwnedName = ({
  type,
  name,
  stacks,
}: {
  readonly type: NamedType;
  readonly name: string;
  readonly stacks: ReadonlyArray<OwnedStack>;
}): Attribution =>
  Function.pipe(
    candidatesOf(type, stacks),
    Array.sort(byLongestPrefix),
    Array.findFirst((candidate) => parseWith(candidate, name)),
    Option.match({
      onSome: (owned) => Attribution.Owned(owned),
      onNone: () => (looksOwned(stacks, name) ? Attribution.Unattributed() : Attribution.Foreign()),
    }),
  );

/**
 * A Workflow or Durable Object namespace belongs to the Worker script that hosts it. One whose host cannot be read is
 * `Unattributed`, because nothing then shows it is another project's.
 */
export const parseHostedName = ({
  host,
  stacks,
}: {
  readonly host: Option.Option<string>;
  readonly stacks: ReadonlyArray<OwnedStack>;
}): Attribution =>
  Option.match(host, {
    onSome: (script) => parseOwnedName({ type: "Cloudflare.Worker", name: script, stacks }),
    onNone: () => Attribution.Unattributed(),
  });

/**
 * Reads a stage given on the command line back into a stage this repository deploys on, as Alchemy names it: one a
 * catalogued stack lists, matched as written or as Alchemy spells it in a name (`live-mark` for `live_mark`), or a run
 * stage. `None` for any other, so a typo is refused rather than reported as an empty stage.
 */
export const knownStage = ({
  stage,
  stacks,
}: {
  readonly stage: string;
  readonly stacks: ReadonlyArray<OwnedStack>;
}) => {
  const spelled = (text: string) => sanitize({ type: "Cloudflare.Worker", text });
  const known = Array.dedupe(Array.flatMap(stacks, ({ stages }) => stages));

  return isRunStage(stage)
    ? Option.some(stage)
    : Function.pipe(
        Array.findFirst(known, (candidate) => candidate === stage),
        Option.orElse(() => Array.findFirst(known, (candidate) => spelled(candidate) === spelled(stage))),
      );
};

/** Every stage a catalogued stack lists, for the message that refuses an unknown one. */
export const knownStages = (stacks: ReadonlyArray<OwnedStack>) =>
  Function.pipe(
    stacks,
    Array.flatMap(({ stages }) => stages),
    Array.dedupe,
    Array.sort(Order.String),
  );
