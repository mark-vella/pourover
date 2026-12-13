import * as Alchemy from "alchemy";
import type { AlchemyContext } from "alchemy/AlchemyContext";
import * as Output from "alchemy/Output";
import { CurrentRuntimeContext, sanitizeKey } from "alchemy/RuntimeContext";
import type { CompiledStack, StackEffect } from "alchemy/Stack";
import type { Stage } from "alchemy/Stage";
import { InMemoryService, State } from "alchemy/State";
import * as Array from "effect/Array";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect, it } from "@effect/vitest";

import { SendingAuthWorker } from "@pourover/backend/auth/worker";
import { MaintenanceCredentialId } from "@pourover/backend/onboarding/maintenance/MaintenanceAdmission";
import { SendingOnboardingWorker } from "@pourover/backend/onboarding/worker";

import Pourover, { composePourover } from "../../alchemy.run.ts";
import { composeAuth } from "../../src/composeAuth.ts";
import { providers } from "../../src/providers.ts";
import { type DeployStage, stageSettings } from "../../src/StageSettings.ts";
import { evaluated } from "../support/evaluated.ts";

// The secrets each Worker or Website may hold, by its name. A Worker left out holds none. Each entry is a binding name
// and where its value comes from: a resource attribute, `Config.<KEY>` for a key the deploy reads from its
// environment, "from Config or a literal" for a secret the compile's own ConfigProvider answers or the stack writes
// out, or, for a native binding of a type not known to carry no credential, that type and the attributes it names.
// A secret in plain text and a value the test cannot classify fail unless a row names that exact line, which no row
// should: `remedyOf` says what to change instead.
const secretBindings: globalThis.Record<string, ReadonlyArray<string>> = {
  // `BetterAuthSecret_text` is Better Auth's signing secret, Alchemy's own Random (`@alchemy.run/better-auth`).
  // `AuthHyperdrive` hands the auth Worker the auth database role's connection string.
  Auth: [
    "ACCOUNT_WRITE_KEY: secret AccountWriteKey.text",
    "AuthHyperdrive: hyperdrive binding of AuthHyperdrive.hyperdriveId",
    "BetterAuthSecret_text: secret BetterAuthSecret.text",
    "MAIL_FROM: secret from Config or a literal",
  ],
  Onboarding: [
    "ACCOUNT_WRITE_KEY: secret AccountWriteKey.text",
    "CLIENT_MAINTENANCE_KEY: secret ClientMaintenanceKey.text",
    "MAIL_FROM: secret from Config or a literal",
  ],
};

// The attributes a Worker may read from another resource as plain text, by resource type. The stand-in answers every
// other attribute of every resource as a secret, so an attribute not listed here counts as one until it is reviewed.
const plainAttributes: globalThis.Record<string, ReadonlyArray<string>> = {
  "Cloudflare.Access.Application": ["aud"],
  "Cloudflare.Hyperdrive": ["hyperdriveId"],
  "Cloudflare.Worker": ["url", "workerName"],
  "Cloudflare.Workflow": ["workflowName"],
};

// The native binding types that grant no credential by themselves: a value, a Worker or class of this account, a
// mail sender, or a rate limit, which carries only its namespace id and limit
// (`@alchemy.run/cloudflare/src/Workers/RateLimit.ts:126-131`). Their contents are still read for a secret. Every other
// type, such as `hyperdrive`, `kv_namespace` or `secrets_store_secret`, is a holding its Worker's row must name.
const credentialFreeTypes = [
  "plain_text",
  "json",
  "service",
  "durable_object_namespace",
  "workflow",
  "send_email",
  "ratelimit",
];

// The types the provider deploys as secrets (`isSecretBinding`, `@alchemy.run/cloudflare/src/Workers/WorkerProvider.ts:2275-2276`).
const secretTypes = ["secret_text", "secret_key"];

// Config keys the compile leaves to its own ConfigProvider. `ALCHEMY_PHASE`, `ALCHEMY_PROFILE`, `CI`, `DOCKER_BIN` and
// `PLANETSCALE_API_BASE_URL` are Alchemy's and its providers' own settings, which reach no Worker; the provider binds
// `ALCHEMY_PHASE` itself. `BACKOFFICE_*` and `MAIL_ZONE_ID` decide which resources the stack declares
// (`readBackofficeSetup`, `MailSendingSubdomain`), and the every-optional case below sets them. The test follows every
// other key the provider leaves unset (`followingConfig`), so a key the stack or a Worker's startup reads shows up
// wherever its value goes. A setting that holds no secret belongs here, with its reason, when the test reports it as
// plain text or when a stack read cannot decode the marker, such as a `Config.Boolean` or a `Config.URL`.
const unfollowedConfigKeys = [
  "ALCHEMY_PHASE",
  "ALCHEMY_PROFILE",
  "BACKOFFICE_ACCESS_ISSUER",
  "BACKOFFICE_OWNER_EMAIL",
  "CI",
  "DOCKER_BIN",
  "MAIL_ZONE_ID",
  "PLANETSCALE_API_BASE_URL",
];

// The resource types that run none of the stack's code: data, DNS, credentials a Worker reads only through a binding,
// a Workflow, which runs inside the Worker that hosts it, and Domain's backfill, which hands the Onboarding Worker only
// values Domain derives from the model. Every Worker and Website is a `Cloudflare.Worker` and is read. A resource of
// any other type fails the test until it is reviewed.
const inertTypes = [
  "Alchemy.Random",
  "Cloudflare.Access.Application",
  "Cloudflare.Domain.Backfill",
  "Cloudflare.Email.SendingSubdomain",
  "Cloudflare.Hyperdrive",
  "Cloudflare.Workflow",
  "Drizzle.Schema",
  "Planetscale.PostgresBranch",
  "Planetscale.PostgresDatabase",
  "Planetscale.PostgresRole",
  "Pourover.AuthRuntimeGrants",
];

const Env = Schema.Record(Schema.String, Schema.Unknown);

// The decodes below refuse a key they do not list, so a new place a value can travel fails the test until it is read.
const strict = { onExcessProperty: "error" } as const;

// The Worker props the stack sets. `env` is read as the provider deploys it. `main` and `exports` are the Worker's
// code, and every other prop is searched for a secret, since a value there can reach the bundle or its assets.
const WorkerProps = Schema.Struct({
  env: Schema.optional(Env),
  main: Schema.optional(Schema.Unknown),
  compatibility: Schema.optional(Schema.Unknown),
  workersDev: Schema.optional(Schema.Unknown),
  observability: Schema.optional(Schema.Unknown),
  exports: Schema.optional(Schema.Unknown),
  assets: Schema.optional(Schema.Unknown),
  vite: Schema.optional(Schema.Unknown),
  // `Website.Vite` copies its props, `rootDir` included, beside `vite` (`@alchemy.run/cloudflare/src/Website/Vite.ts:298`).
  rootDir: Schema.optional(Schema.Unknown),
  isExternal: Schema.optional(Schema.Unknown),
  access: Schema.optional(Schema.Unknown),
});

// A Worker's binding contract (`@alchemy.run/cloudflare/src/Workers/Worker.ts:1498-1558`). `cache`, `observability`
// and `crons` are settings, `retiringClasses` names Durable Object classes whose objects move to another class
// (`Workers/DurableObjectRetirement.ts:7-35`), and `hyperdrives` and `devRemote` are read only by `alchemy dev`.
// `containers` must be empty, so a container fails the test until its holdings are read.
const BoundData = Schema.Struct({
  env: Schema.optional(Env),
  bindings: Schema.Unknown.pipe(Schema.Array, Schema.optional),
  cache: Schema.optional(Schema.Unknown),
  observability: Schema.optional(Schema.Unknown),
  crons: Schema.optional(Schema.Unknown),
  retiringClasses: Schema.optional(Schema.Unknown),
  hyperdrives: Schema.optional(Schema.Unknown),
  devRemote: Schema.optional(Schema.Unknown),
  containers: Schema.optional(Schema.Tuple([])),
});

type BoundDatum = typeof BoundData.Type;

const NativeBinding = Schema.Struct({ type: Schema.String, name: Schema.String });

// The provider deploys a `Redacted`, or the redacted marker a runtime context parses, as `secret_text`
// (`secretTextFromEnvValue`, `@alchemy.run/cloudflare/src/Workers/WorkerProvider.ts:2470-2479`).
const RedactedMarker = Schema.TaggedStruct("Redacted", { value: Schema.Unknown });

const decodeSecret = Schema.decodeUnknownOption(Schema.Union([Schema.Redacted(Schema.Unknown), RedactedMarker]));

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const markerPattern = /<<(secret|resource) ([^>]+)>>/gu;

const plainValueOf = (fqn: string, attribute: string) => `${fqn}.${attribute}.example.test`;

/** Each plain attribute of the stack's resources, by the value the stand-in answers for it. */
const plainValuesOf = <A>(declared: CompiledStack<A>) =>
  Array.flatMap(Record.values(declared.resources), ({ FQN, Type }) =>
    Array.map(plainAttributes[Type] ?? [], (attribute) => ({
      source: `${FQN}.${attribute}`,
      value: plainValueOf(FQN, attribute),
    })),
  );

/**
 * What each resource resolves to. A plain attribute is a string. Every other attribute is a `Redacted` of a marker
 * naming its resource and attribute, as a deploy hands over a secret attribute: the provider routes an env value by
 * that wrapper, `Redacted.value` gives the marker, and the marker is the wrapper's label, so JSON prints it wherever it
 * sits in a native binding or another prop. A resource bound whole serializes to a marker of its own, which the test
 * cannot classify.
 */
const upstreamOf = <A>(declared: CompiledStack<A>) =>
  Record.fromEntries(
    Array.map(Record.values(declared.resources), ({ FQN, Type }) => {
      const plain = plainAttributes[Type] ?? [];

      const attribute = (name: string) => {
        if (name === "toJSON") {
          return () => `<<resource ${FQN}>>`;
        }

        const marker = `<<secret ${FQN}.${name}>>`;

        return Array.contains(plain, name) ? plainValueOf(FQN, name) : Redacted.make(marker, { label: marker });
      };

      const standIn = new Proxy(
        {},
        { get: (_target, name) => (Predicate.isString(name) ? attribute(name) : undefined) },
      );

      return [FQN, standIn];
    }),
  );

const markersIn = (text: string, kind: "secret" | "resource") =>
  Function.pipe(
    Array.fromIterable(String.matchAll(markerPattern)(text)),
    Array.flatMap(([, found, source]) => (found === kind && source !== undefined ? [source] : [])),
    Array.dedupe,
  );

const sourcesOf = (sources: ReadonlyArray<string>) => Array.join(sources, " + ");

/**
 * The line a deployed binding called `name` adds, from its value as the provider serializes it: none for a plain value
 * that carries no secret, and one for a secret, a secret in plain text, or a resource bound whole.
 */
const holdings = (name: string, text: string, secret: boolean): ReadonlyArray<string> => {
  const resources = markersIn(text, "resource");
  const sources = markersIn(text, "secret");

  if (Array.isReadonlyArrayNonEmpty(resources)) {
    return [`${name}: unclassified, holds the resource ${sourcesOf(resources)}`];
  }

  if (secret) {
    return [
      `${name}: secret ${Array.isReadonlyArrayNonEmpty(sources) ? sourcesOf(sources) : "from Config or a literal"}`,
    ];
  }

  return Array.isReadonlyArrayNonEmpty(sources) ? [`${name}: plain text of ${sourcesOf(sources)}`] : [];
};

/**
 * The line a native binding adds. A secret type is a secret, a type that carries no credential is read as a value, and
 * any other type is a line naming it and the attributes it is given, secret or plain, which its Worker's row must name.
 */
const nativeHoldings = (
  binding: typeof NativeBinding.Type,
  text: string,
  plainValues: ReadonlyArray<{ readonly source: string; readonly value: string }>,
): ReadonlyArray<string> => {
  const { type, name } = binding;

  if (Array.contains(secretTypes, type) || Array.contains(credentialFreeTypes, type)) {
    return holdings(name, text, Array.contains(secretTypes, type));
  }

  const resources = markersIn(text, "resource");

  if (Array.isReadonlyArrayNonEmpty(resources)) {
    return [`${name}: unclassified, holds the resource ${sourcesOf(resources)}`];
  }

  const plain = Array.flatMap(plainValues, ({ source, value }) => (String.includes(value)(text) ? [source] : []));
  const sources = Array.dedupe([...markersIn(text, "secret"), ...plain]);

  return [`${name}: ${type} binding${Array.isReadonlyArrayNonEmpty(sources) ? ` of ${sourcesOf(sources)}` : ""}`];
};

/**
 * What each Worker or Website would deploy, as one line per binding that holds a secret or a value the test cannot
 * classify. Every `Cloudflare.Worker` is read, and a resource of a type `inertTypes` does not list is unclassified.
 * The provider merges every bound `env` into the Worker's own, skips an env name a native binding already has, skips an undefined value, and routes a resolved
 * `Redacted` to `secret_text`, a string to `plain_text` and anything else to `json` (`newsWithBoundEnv` and
 * `appendAlchemyAndEnvBindings`, `@alchemy.run/cloudflare/src/Workers/WorkerProvider.ts:2481-2529`). A native binding
 * counts by its type (`nativeHoldings`), and a secret in any other prop but `main` and `exports` counts wherever it
 * sits. A value that fails to
 * decode or to serialize fails the test, and an env value an Output or Config resolves to nothing is unclassified.
 */
const heldSecrets = Effect.fnUntraced(function* <A>(declared: CompiledStack<A>) {
  const upstream = upstreamOf(declared);
  const plainValues = plainValuesOf(declared);

  const resources = Record.values(declared.resources);
  const readers = Array.filter(resources, ({ Type }) => Type === "Cloudflare.Worker");

  const unknown = Array.flatMap(resources, ({ FQN, Type }) =>
    Type === "Cloudflare.Worker" || Array.contains(inertTypes, Type)
      ? []
      : [[FQN, [`unclassified, a resource of type ${Type}`]] as const],
  );

  const held = yield* Effect.forEach(
    readers,
    ({ FQN, Props }) =>
      Effect.gen(function* () {
        const {
          env: ownEnv,
          main: _main,
          exports: _exports,
          ...settings
        } = yield* Schema.decodeUnknownEffect(WorkerProps)(Props, strict);

        const bound = yield* Effect.forEach(
          declared.bindings[FQN] ?? [],
          ({ data }) => Schema.decodeUnknownEffect(BoundData)(data, strict),
          { concurrency: 1 },
        );

        const resolvedSettings = yield* Output.evaluate(settings, upstream);

        const settingsText = yield* encodeJson(resolvedSettings);
        const settingSources = markersIn(settingsText, "secret");

        const fromSettings = Array.isReadonlyArrayNonEmpty(settingSources)
          ? [`props: hold ${sourcesOf(settingSources)}`]
          : [];

        const resolvedNatives = yield* Output.evaluate(
          Array.flatMap(bound, ({ bindings }) => bindings ?? []),
          upstream,
        );

        const natives = yield* Effect.forEach(
          resolvedNatives,
          (native) =>
            Effect.all(
              { binding: Schema.decodeUnknownEffect(NativeBinding)(native), text: encodeJson(native) },
              { concurrency: 1 },
            ),
          { concurrency: 1 },
        );

        const fromNatives = Array.flatMap(natives, ({ binding, text }) => nativeHoldings(binding, text, plainValues));

        const nativeNames = Array.map(natives, ({ binding }) => binding.name);
        const env = Array.reduce(bound, ownEnv ?? {}, (merged, { env: added }) => ({ ...merged, ...added }));
        const deployedEnv = Record.filter(env, (_value, name) => !Array.contains(nativeNames, name));
        const resolvedEnv = yield* Output.evaluate(deployedEnv, upstream);

        const fromEnv = yield* Effect.forEach(
          Record.toEntries(deployedEnv),
          ([name, declaredValue]) =>
            Effect.gen(function* () {
              const resolved = resolvedEnv[name];

              if (resolved === undefined) {
                return declaredValue === undefined ? [] : [`${name}: unclassified, resolves to nothing`];
              }

              const secret = decodeSecret(resolved);

              const deployed = Option.match(secret, {
                onNone: () => resolved,
                onSome: (value) => (Redacted.isRedacted(value) ? Redacted.value(value) : value.value),
              });

              const text = yield* encodeJson(deployed);

              return holdings(name, text, Option.isSome(secret));
            }),
          { concurrency: 1 },
        );

        const lines = [...Array.flatten(fromEnv), ...fromNatives, ...fromSettings];

        return [FQN, Array.sort(Array.dedupe(lines), Order.String)] as const;
      }),
    { concurrency: 1 },
  );

  return Record.fromEntries([...held, ...unknown]);
});

/**
 * The compile's ConfigProvider, extended to follow every key it leaves unset but the unfollowed ones. A deploy binds
 * each key a Worker's startup reads to that Worker as a `Redacted` when the deploying environment holds it
 * (`alchemy/src/Platform.ts:559-599`, merged into the Worker's `env` at `:654-660`), so a startup read binds a secret
 * marker named `Config.<KEY>` through the same runtime context, under the key Alchemy sanitizes (`:572`), and still
 * answers nothing: answering would feed the marker to the Worker's typed reads. So a startup read always sees its key
 * unset, and a read or binding a Worker's startup makes only when another key is set is not compiled. A read outside
 * any Worker is answered with the marker, so the value shows wherever the stack sends it, unless its key is in
 * `unset`. `answered` records each key answered so.
 */
const followingConfig =
  (unset: ReadonlyArray<string>, answered: Ref.Ref<ReadonlyArray<string>>) =>
  (provided: ConfigProvider.ConfigProvider) =>
    ConfigProvider.make(
      Effect.fnUntraced(function* (path) {
        const node = yield* provided.load(path);

        const key = sanitizeKey(
          Array.join(
            Array.map(path, (segment) => `${segment}`),
            "_",
          ),
        );

        if (node !== undefined || Array.contains(unfollowedConfigKeys, key)) {
          return node;
        }

        const marker = `<<secret Config.${key}>>`;
        const runtime = yield* CurrentRuntimeContext;

        if (runtime !== undefined) {
          yield* runtime.set(key, Output.literal(Redacted.make(marker)));

          return undefined;
        }

        if (Array.contains(unset, key)) {
          return undefined;
        }

        yield* Ref.update(answered, Array.append(key));

        return ConfigProvider.makeValue(marker);
      }),
    );

type Holdings = globalThis.Record<string, ReadonlyArray<string>>;

type StackOf<A> = StackEffect<CompiledStack<A>, Config.ConfigError, Stage | AlchemyContext>;

/** A stack read that could not decode the marker the test answered for one of its keys. */
class FollowedKeyUndecodable extends Schema.TaggedError<FollowedKeyUndecodable, { readonly brand: unique symbol }>()(
  "FollowedKeyUndecodable",
  { message: Schema.String },
) {}

const namesKey = (error: Config.ConfigError, key: string) => String.includes(`at ["${key}"]`)(error.message);

/**
 * One compile, with the keys in `unset` left unset and every other followed key a read outside any Worker makes
 * answered. None when the stack fails naming a key in `unset`, since a stage cannot deploy it so. A read outside any
 * Worker that cannot decode its marker, and whose error the stack does not catch, fails with the key to list, or with
 * Effect's bare `ConfigError` when the key is nested or dashed, which the error names otherwise than `answered` does.
 */
const compileOnce = Effect.fnUntraced(function* <A, E>(
  stack: StackOf<A>,
  stage: string,
  read: (declared: CompiledStack<A>) => Effect.Effect<Holdings, E, State>,
  env: globalThis.Record<string, string>,
  unset: ReadonlyArray<string>,
) {
  const answered = yield* Ref.make<ReadonlyArray<string>>([]);

  const held = yield* evaluated(stack, stage, read, env, followingConfig(unset, answered)).pipe(
    Effect.asSome,
    Effect.catchIf(
      (error): error is Config.ConfigError => error instanceof Config.ConfigError,
      Effect.fnUntraced(function* (error) {
        if (Array.some(unset, (key) => namesKey(error, key))) {
          return Option.none<Holdings>();
        }

        const keys = yield* Ref.get(answered);
        const undecodable = Array.filter(keys, (key) => namesKey(error, key));

        if (!Array.isReadonlyArrayNonEmpty(undecodable)) {
          return yield* Effect.fail(error);
        }

        return yield* FollowedKeyUndecodable.make({
          message: `${error.message}\nThe secrets test answers ${Array.join(undecodable, ", ")} with a secret marker, which this read cannot decode. If it holds no secret, add it to unfollowedConfigKeys in apps/infra/test/stack/secret-bindings.test.ts with a reason.`,
        });
      }),
    ),
  );

  const keys = yield* Ref.get(answered);

  return { held, answered: Array.dedupe(keys) };
});

const unionOf = (held: ReadonlyArray<Holdings>) =>
  Array.reduce(held, {}, (all: Holdings, one) =>
    Record.union(all, one, (first, second) => Array.sort(Array.union(first, second), Order.String)),
  );

/**
 * The holdings of a stack across the compiles below, which are not all its Config branches. It compiles once with every
 * followed key a read outside any Worker makes answered, then once per such key with that key alone unset, as a stage
 * that leaves it unset deploys, and joins what each compile holds. No compile leaves two such keys unset or gives a key
 * a value other than its marker, so the branches those would take are not compiled.
 */
const compiled = Effect.fnUntraced(function* <A, E>(
  stack: StackOf<A>,
  stage: string,
  read: (declared: CompiledStack<A>) => Effect.Effect<Holdings, E, State>,
  env: globalThis.Record<string, string> = {},
) {
  const first = yield* compileOnce(stack, stage, read, env, []);

  const branches = yield* Effect.forEach(first.answered, (key) => compileOnce(stack, stage, read, env, [key]), {
    concurrency: 1,
  });

  return unionOf(Array.getSomes([first.held, ...Array.map(branches, ({ held }) => held)]));
});

const granted = (worker: string) => secretBindings[worker] ?? [];

/** Each Worker's holdings beyond its row, keeping only the Workers that hold one. */
const beyondTheTable = (held: Holdings) =>
  Record.filter(
    Record.map(held, (secrets, worker) => Array.difference(secrets, granted(worker))),
    Array.isReadonlyArrayNonEmpty,
  );

/** Each row's secrets its Worker does not hold, keeping only the rows that miss one. */
const missingFromWorkers = (held: Holdings): Holdings =>
  Record.filter(
    Record.map(secretBindings, (secrets, worker) => Array.difference(secrets, held[worker] ?? [])),
    Array.isReadonlyArrayNonEmpty,
  );

const tablePath = "apps/infra/test/stack/secret-bindings.test.ts";

/** What to change for one line a Worker, or a resource of an unlisted type, holds beyond its row. */
const remedyOf = (holder: string, line: string) => {
  if (String.includes(": plain text of Config.")(line)) {
    return `a Config setting reaches it as text. If its key holds no secret, add the key to unfollowedConfigKeys with a reason. If it holds one, read it with Config.Redacted and add the secret line it then reports to the ${holder} row of secretBindings.`;
  }

  if (String.includes(": plain text of ")(line)) {
    return `a secret reaches it as plain text, which no row should grant. Bind the Redacted value itself, which deploys as secret_text, and add the secret line it then reports to the ${holder} row of secretBindings, or remove the binding.`;
  }

  if (String.startsWith("unclassified, a resource of type ")(line)) {
    return "a resource of a type the test has not reviewed. If it runs none of the stack's code and hands no Worker a value, add its type to inertTypes with a reason; otherwise teach heldSecrets to read it.";
  }

  if (String.includes(": unclassified, ")(line)) {
    return "a value the test cannot classify. Bind a resource attribute or a value that resolves, not a resource whole or nothing.";
  }

  if (String.startsWith("props: ")(line)) {
    return "a secret in a Worker prop other than env reaches its code or assets. Bind it through env instead.";
  }

  return `if ${holder} must hold it, add this line to its row in secretBindings; otherwise remove the binding.`;
};

/** The failure message for holdings beyond the table and rows their Worker does not hold, one line each. */
const explain = (beyond: Holdings, missing: Holdings = {}) =>
  Array.join(
    [
      `Secrets beyond the table in ${tablePath}:`,
      ...Array.flatMap(Record.toEntries(beyond), ([holder, lines]) =>
        Array.map(lines, (line) => `- ${holder} holds "${line}": ${remedyOf(holder, line)}`),
      ),
      ...Array.flatMap(Record.toEntries(missing), ([worker, lines]) =>
        Array.map(lines, (line) => `- the ${worker} row grants "${line}", which ${worker} does not hold: remove it.`),
      ),
    ],
    "\n",
  );

it.effect.each(Record.keys(stageSettings) satisfies ReadonlyArray<DeployStage>)(
  "no Worker of the %s stack holds a secret its row of the table leaves out",
  (stage) =>
    Effect.gen(function* () {
      const held = yield* compiled(Pourover, stage, heldSecrets);
      const beyond = beyondTheTable(held);

      expect(beyond, explain(beyond)).toEqual({});
    }),
);

// Every switch on: a stage that records resolutions, runs maintenance, declares the backoffice and sends mail from its
// own subdomain.
const everyOptionalWorker = Alchemy.Stack(
  "PouroverSecretBindings",
  { providers, state: Layer.succeed(State, InMemoryService()) },
  composePourover({
    accountResolution: "record",
    clientMaintenance: Option.some({
      credentialId: MaintenanceCredentialId.make("owner-2026-11"),
      expiresAt: DateTime.makeUnsafe("2027-02-01T00:00:00Z"),
    }),
  }),
);

it.effect("with every optional Worker declared, each Worker holds exactly the secrets its row grants", () =>
  Effect.gen(function* () {
    const held = yield* compiled(everyOptionalWorker, "prod", heldSecrets, {
      BACKOFFICE_OWNER_EMAIL: "owner@example.test",
      BACKOFFICE_ACCESS_ISSUER: "https://pourover-test.cloudflareaccess.com",
      MAIL_ZONE_ID: "planted-zone",
    });

    expect(Function.pipe(Record.keys(held), Array.sort(Order.String))).toEqual([
      "Api",
      "Auth",
      "BackofficeGateway",
      "ClientMaintenance",
      "Onboarding",
      "WwwApp",
      "WwwBackoffice",
    ]);
    const beyond = beyondTheTable(held);
    const missing = missingFromWorkers(held);

    expect({ beyond, missing }, explain(beyond, missing)).toEqual({ beyond: {}, missing: {} });
  }),
);

/** A copy of the compiled stack with one more datum bound to `worker`, as `worker.bind` would add it. */
const withBound = <A>(declared: CompiledStack<A>, worker: string, data: BoundDatum): CompiledStack<A> => {
  const existing = declared.bindings[worker] ?? [];

  return {
    ...declared,
    bindings: { ...declared.bindings, [worker]: Array.append(existing, { sid: "Planted", data }) },
  };
};

/** The account write key's Output, as `composeAuth` binds it on the auth Worker. */
const accountWriteKeyOf = Effect.fnUntraced(function* <A>(declared: CompiledStack<A>) {
  const bound = yield* Effect.forEach(
    declared.bindings.Auth ?? [],
    ({ data }) => Schema.decodeUnknownEffect(BoundData)(data),
    { concurrency: 1 },
  );

  return yield* Function.pipe(
    Array.findFirst(bound, ({ env }) => env?.ACCOUNT_WRITE_KEY !== undefined),
    Option.flatMap(({ env }) => Option.fromNullishOr(env?.ACCOUNT_WRITE_KEY)),
    Option.filter(Output.isOutput),
    Effect.fromOption,
  );
});

// A Redacted attribute of a resource other than a Random, bound as `composeAuth`'s caller would bind it.
const rolePasswordOnTheGateway = Alchemy.Stack(
  "PouroverPlantedRolePassword",
  { providers, state: Layer.succeed(State, InMemoryService()) },
  Effect.gen(function* () {
    const { authDatabase, api } = yield* composeAuth(
      SendingAuthWorker,
      SendingOnboardingWorker,
      undefined,
      stageSettings.prod,
    );

    yield* api.bind`DB_PASSWORD`({ env: { DB_PASSWORD: authDatabase.role.password } });
  }),
);

/** A copy of the compiled stack with more props on `worker`'s declaration, which fails when no such Worker exists. */
const withProps = <A>(declared: CompiledStack<A>, worker: string, props: typeof WorkerProps.Type) =>
  Effect.map(
    Effect.fromOption(
      Record.modify(declared.resources, worker, (resource) => ({
        ...resource,
        Props: { ...resource.Props, ...props },
      })),
    ),
    (resources): CompiledStack<A> => ({ ...declared, resources }),
  );

// The auth database's Hyperdrive bound on the gateway, as `Cloudflare.Hyperdrive.Connect` binds it.
const authHyperdriveOnTheGateway = Alchemy.Stack(
  "PouroverPlantedHyperdrive",
  { providers, state: Layer.succeed(State, InMemoryService()) },
  Effect.gen(function* () {
    const { authDatabase, api } = yield* composeAuth(
      SendingAuthWorker,
      SendingOnboardingWorker,
      undefined,
      stageSettings.prod,
    );

    yield* api.bind`DB`({ bindings: [{ type: "hyperdrive", name: "DB", id: authDatabase.hyperdrive.hyperdriveId }] });
  }),
);

// A Secrets Store secret bound on the gateway, as `Cloudflare.SecretsStore.ReadSecret` binds it.
const storeSecretOnTheGateway = Alchemy.Stack(
  "PouroverPlantedStoreSecret",
  { providers, state: Layer.succeed(State, InMemoryService()) },
  Effect.gen(function* () {
    const { api } = yield* composeAuth(SendingAuthWorker, SendingOnboardingWorker, undefined, stageSettings.prod);
    const key = yield* Alchemy.Random("PlantedKey");
    const store = yield* Cloudflare.SecretsStore.Store("PlantedStore", {});
    const secret = yield* Cloudflare.SecretsStore.Secret("PlantedSecret", { store, value: key.text });

    yield* api.bind`SECRET`({
      bindings: [
        { type: "secrets_store_secret", name: "SECRET", secretName: secret.secretName, storeId: secret.storeId },
      ],
    });
  }),
);

// A deploy credential the stack reads from Config and hands to the gateway.
const configKeyOnTheGateway = Alchemy.Stack(
  "PouroverPlantedConfigKey",
  { providers, state: Layer.succeed(State, InMemoryService()) },
  Effect.gen(function* () {
    const { api } = yield* composeAuth(SendingAuthWorker, SendingOnboardingWorker, undefined, stageSettings.prod);
    const token = yield* Config.Redacted("DEPLOY_TOKEN");

    yield* api.bind`DEPLOY_TOKEN`({ env: { DEPLOY_TOKEN: token } });
  }),
);

// A Worker whose startup reads a deploy credential from Config, which a deploy binds to it when its shell holds one,
// under the key Alchemy sanitizes.
class PlantedReader extends Cloudflare.Worker<PlantedReader>()(
  "PlantedReader",
  { main: import.meta.url },
  Effect.gen(function* () {
    yield* Config.option(Config.Redacted("DEPLOY-TOKEN"));

    return { fetch: Effect.succeed(HttpServerResponse.text("ok")) };
  }),
) {}

// A Worker with a prop the check does not read, which could carry a value the check would miss.
class PlacedWorker extends Cloudflare.Worker<PlacedWorker>()(
  "PlacedWorker",
  { main: import.meta.url, placement: { mode: "smart" } },
  Effect.succeed({ fetch: Effect.succeed(HttpServerResponse.text("ok")) }),
) {}

const placedWorker = Alchemy.Stack(
  "PouroverPlantedProp",
  { providers, state: Layer.succeed(State, InMemoryService()) },
  Effect.asVoid(PlacedWorker),
);

const startupConfigReader = Alchemy.Stack(
  "PouroverPlantedStartupRead",
  { providers, state: Layer.succeed(State, InMemoryService()) },
  Effect.asVoid(PlantedReader),
);

/** A prod stack that adds `plant` to what `composeAuth` declares. */
const withPlant = (
  name: string,
  plant: (declared: Effect.Success<ReturnType<typeof composeAuth>>) => Effect.Effect<void, Config.ConfigError>,
) =>
  Alchemy.Stack(
    name,
    { providers, state: Layer.succeed(State, InMemoryService()) },
    Effect.flatMap(composeAuth(SendingAuthWorker, SendingOnboardingWorker, undefined, stageSettings.prod), plant),
  );

// The auth database role's password on the gateway only while an optional setting is unset, as every stage that
// leaves it unset deploys, and its mirror, only while the setting is set.
const passwordUnlessProxied = withPlant("PouroverPlantedUnsetBranch", ({ api, authDatabase }) =>
  Effect.gen(function* () {
    const proxy = yield* Config.option(Config.String("DB_PROXY_URL"));

    if (Option.isNone(proxy)) {
      yield* api.bind`DB_PASSWORD`({ env: { DB_PASSWORD: authDatabase.role.password } });
    }
  }),
);

const passwordWhenProxied = withPlant("PouroverPlantedSetBranch", ({ api, authDatabase }) =>
  Effect.gen(function* () {
    const proxy = yield* Config.option(Config.String("DB_PROXY_URL"));

    if (Option.isSome(proxy)) {
      yield* api.bind`DB_PASSWORD`({ env: { DB_PASSWORD: authDatabase.role.password } });
    }
  }),
);

// The unset branch of an optional setting in a stack that also requires another setting.
const passwordUnlessProxiedBesideARequiredKey = withPlant("PouroverPlantedRequiredKey", ({ api, authDatabase }) =>
  Effect.gen(function* () {
    yield* Config.String("DB_REGION");
    const proxy = yield* Config.option(Config.String("DB_PROXY_URL"));

    if (Option.isNone(proxy)) {
      yield* api.bind`DB_PASSWORD`({ env: { DB_PASSWORD: authDatabase.role.password } });
    }
  }),
);

// The auth database role's password, unwrapped with `Redacted.value`, in a secret and a plain native binding.
const unwrappedPasswordOnTheGateway = withPlant("PouroverPlantedUnwrappedPassword", ({ api, authDatabase }) =>
  Effect.gen(function* () {
    const password = authDatabase.role.password.pipe(Output.map(Redacted.value));

    yield* api.bind`S`({
      bindings: [
        { type: "secret_text", name: "S", text: password },
        { type: "plain_text", name: "P", text: password },
      ],
    });
  }),
);

// A typed stack setting, which cannot decode the marker the test answers for it.
const typedSetting = withPlant("PouroverPlantedTypedSetting", () =>
  Config.Boolean("ENABLE_FOO").pipe(Config.option, Effect.asVoid),
);

// A plain stack setting bound on the gateway.
const plainSettingOnTheGateway = withPlant("PouroverPlantedPlainSetting", ({ api }) =>
  Effect.gen(function* () {
    const level = yield* Config.String("LOG_LEVEL_NAME").pipe(Config.withDefault("info"));

    yield* api.bind`LOG`({ env: { LOG: level } });
  }),
);

describe("the check finds a secret wherever it is bound", () => {
  it.effect.each([
    ["only while an optional setting is unset", passwordUnlessProxied],
    ["only while an optional setting is set", passwordWhenProxied],
    ["only while an optional setting is unset, beside a required one", passwordUnlessProxiedBesideARequiredKey],
  ] as const)("a database role's password on the gateway %s", ([, stack]) =>
    Effect.gen(function* () {
      const held = yield* compiled(stack, "prod", heldSecrets);

      expect(beyondTheTable(held)).toEqual({ Api: ["DB_PASSWORD: secret AuthRuntimeRestricted.password"] });
    }),
  );

  it.effect("the account write key on the gateway as plain text through env", () =>
    Effect.gen(function* () {
      const held = yield* compiled(Pourover, "prod", (declared) =>
        Effect.flatMap(accountWriteKeyOf(declared), (key) =>
          heldSecrets(withBound(declared, "Api", { env: { ACCOUNT_WRITE_KEY: Output.map(key, Redacted.value) } })),
        ),
      );

      expect(beyondTheTable(held)).toEqual({ Api: ["ACCOUNT_WRITE_KEY: plain text of AccountWriteKey.text"] });
    }),
  );

  it.effect("the account write key on the gateway through a plain_text binding", () =>
    Effect.gen(function* () {
      const held = yield* compiled(Pourover, "prod", (declared) =>
        Effect.flatMap(accountWriteKeyOf(declared), (key) =>
          heldSecrets(
            withBound(declared, "Api", {
              bindings: [{ type: "plain_text", name: "WRITE_KEY", text: key }],
            }),
          ),
        ),
      );

      expect(beyondTheTable(held)).toEqual({ Api: ["WRITE_KEY: plain text of AccountWriteKey.text"] });
    }),
  );

  it.effect("a database role's password on the gateway", () =>
    Effect.gen(function* () {
      const held = yield* compiled(rolePasswordOnTheGateway, "prod", heldSecrets);

      expect(beyondTheTable(held)).toEqual({ Api: ["DB_PASSWORD: secret AuthRuntimeRestricted.password"] });
    }),
  );

  it.effect("a redacted marker on the gateway, as a runtime context parses one", () =>
    Effect.gen(function* () {
      const held = yield* compiled(Pourover, "prod", (declared) =>
        heldSecrets(withBound(declared, "Api", { env: { MARKED: RedactedMarker.make({ value: "secret" }) } })),
      );

      expect(beyondTheTable(held)).toEqual({ Api: ["MARKED: secret from Config or a literal"] });
    }),
  );

  it.effect("a resource bound as a value, which the test cannot classify", () =>
    Effect.gen(function* () {
      const held = yield* compiled(Pourover, "prod", (declared) =>
        Effect.gen(function* () {
          const role = yield* Effect.fromOption(Record.get(declared.resources, "AuthRuntimeRestricted"));

          return yield* heldSecrets(withBound(declared, "Api", { env: { ROLE: role } }));
        }),
      );

      expect(beyondTheTable(held)).toEqual({ Api: ["ROLE: unclassified, holds the resource AuthRuntimeRestricted"] });
    }),
  );

  it.effect("an Output that resolves to nothing, which the test cannot classify", () =>
    Effect.gen(function* () {
      const held = yield* compiled(Pourover, "prod", (declared) =>
        Effect.flatMap(accountWriteKeyOf(declared), (key) =>
          heldSecrets(withBound(declared, "Api", { env: { NOTHING: Output.map(key, () => undefined) } })),
        ),
      );

      expect(beyondTheTable(held)).toEqual({ Api: ["NOTHING: unclassified, resolves to nothing"] });
    }),
  );

  it.effect("fails on a malformed entry beside the account write key", () =>
    Effect.gen(function* () {
      const error = yield* compiled(Pourover, "prod", (declared) =>
        Effect.flatMap(accountWriteKeyOf(declared), (key) =>
          heldSecrets(
            withBound(declared, "Api", {
              env: { ACCOUNT_WRITE_KEY: key },
              bindings: [{ type: "plain_text", text: "x" }],
            }),
          ),
        ),
      ).pipe(Effect.flip);

      expect({ tag: error._tag, at: String.includes('at ["name"]')(error.message) }).toEqual({
        tag: "SchemaError",
        at: true,
      });
    }),
  );

  it.effect("the auth database's Hyperdrive on the gateway", () =>
    Effect.gen(function* () {
      const held = yield* compiled(authHyperdriveOnTheGateway, "prod", heldSecrets);

      expect(beyondTheTable(held)).toEqual({ Api: ["DB: hyperdrive binding of AuthHyperdrive.hyperdriveId"] });
    }),
  );

  it.effect("a Secrets Store secret on the gateway", () =>
    Effect.gen(function* () {
      const held = yield* compiled(storeSecretOnTheGateway, "prod", heldSecrets);

      expect(beyondTheTable(held)).toEqual({
        Api: ["SECRET: secrets_store_secret binding of PlantedSecret.secretName + PlantedSecret.storeId"],
        PlantedSecret: ["unclassified, a resource of type Cloudflare.SecretsStore.Secret"],
        PlantedStore: ["unclassified, a resource of type Cloudflare.SecretsStore"],
      });
    }),
  );

  it.effect("a native binding of a type the test does not know", () =>
    Effect.gen(function* () {
      const held = yield* compiled(Pourover, "prod", (declared) =>
        heldSecrets(
          withBound(declared, "Api", { bindings: [{ type: "kv_namespace", name: "CACHE", namespaceId: "planted" }] }),
        ),
      );

      expect(beyondTheTable(held)).toEqual({ Api: ["CACHE: kv_namespace binding"] });
    }),
  );

  it.effect("a Config key the stack reads and binds on the gateway", () =>
    Effect.gen(function* () {
      const held = yield* compiled(configKeyOnTheGateway, "prod", heldSecrets);

      expect(beyondTheTable(held)).toEqual({ Api: ["DEPLOY_TOKEN: secret Config.DEPLOY_TOKEN"] });
    }),
  );

  it.effect("a Config key a Worker reads at startup", () =>
    Effect.gen(function* () {
      const held = yield* compiled(startupConfigReader, "prod", heldSecrets);

      expect(beyondTheTable(held)).toEqual({ PlantedReader: ["DEPLOY_TOKEN: secret Config.DEPLOY_TOKEN"] });
    }),
  );

  it.effect("a secret in a Worker prop other than env", () =>
    Effect.gen(function* () {
      const held = yield* compiled(Pourover, "prod", (declared) =>
        Effect.flatMap(accountWriteKeyOf(declared), (key) =>
          Effect.flatMap(withProps(declared, "WwwApp", { vite: { define: { WRITE_KEY: key } } }), heldSecrets),
        ),
      );

      expect(beyondTheTable(held)).toEqual({ WwwApp: ["props: hold AccountWriteKey.text"] });
    }),
  );

  it.effect("fails on a Worker prop the test does not read", () =>
    Effect.gen(function* () {
      const error = yield* compiled(placedWorker, "prod", heldSecrets).pipe(Effect.flip);

      expect(error.message).toBe('Expected no excess property\n  at ["placement"]');
    }),
  );

  it.effect("a secret_text binding built with Redacted.value is a secret its row can grant", () =>
    Effect.gen(function* () {
      const held = yield* compiled(unwrappedPasswordOnTheGateway, "prod", heldSecrets);

      expect(beyondTheTable(held)).toEqual({
        Api: ["P: plain text of AuthRuntimeRestricted.password", "S: secret AuthRuntimeRestricted.password"],
      });
    }),
  );

  it.effect("fails on a typed stack setting, naming the key and the list it belongs in", () =>
    Effect.gen(function* () {
      const error = yield* compiled(typedSetting, "prod", heldSecrets).pipe(Effect.flip);

      expect({ tag: error._tag, hint: String.includes("ENABLE_FOO with a secret marker")(error.message) }).toEqual({
        tag: "FollowedKeyUndecodable",
        hint: true,
      });
    }),
  );

  it.effect("names the list a plain stack setting on the gateway belongs in", () =>
    Effect.gen(function* () {
      const held = yield* compiled(plainSettingOnTheGateway, "prod", heldSecrets);
      const beyond = beyondTheTable(held);

      expect({ beyond, hint: String.includes("add the key to unfollowedConfigKeys")(explain(beyond)) }).toEqual({
        beyond: { Api: ["LOG: plain text of Config.LOG_LEVEL_NAME"] },
        hint: true,
      });
    }),
  );
});
