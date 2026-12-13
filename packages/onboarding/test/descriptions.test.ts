/// <reference types="vite/client" />
import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcSchema from "effect/rpc/RpcSchema";
import type * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as String from "effect/String";

import * as Domain from "@alchemy.run/domain";
import { describe, expect, it } from "@effect/vitest";

import { Onboarding } from "../src/Onboarding.model.ts";

// Every Domain block keeps its `description` in `annotations` (@alchemy.run/domain/src/Annotations.ts:28-33); a
// rejection or error keeps it on its schema, where the OpenAPI document reads it (effect src/http-api/OpenApi.ts:999-1001).
type Block = { readonly name: string; readonly annotations: { readonly description?: string | undefined } };

type Api = {
  readonly apiName: string;
  readonly annotations: Block["annotations"];
  readonly serves: ReadonlyArray<{
    readonly kind: string;
    readonly tag?: string;
    readonly viewName?: string;
    readonly annotations: Block["annotations"];
  }>;
  readonly group: { readonly requests: ReadonlyMap<string, Rpc.Any> };
};

// A model's definitions list neither its Apis nor its External Systems (@alchemy.run/domain/src/Kernel.ts:65-72), so the
// walk takes every export of every module of the package by its `kind` (`Api.ts:1108`, `ExternalSystem.ts:339`), and a
// new one cannot be left out. Vitest expands `import.meta.glob` (vite/types/importMeta.d.ts:29).
const exported = Array.flatMap(
  Record.values(import.meta.glob<globalThis.Record<string, unknown>>("../src/**/*.ts", { eager: true })),
  Record.values,
);

// `Domain.Api.Any` leaves out the RPC group every Api carries (`Api.ts:387-388`, `:1458-1472`).
const isApi = (value: unknown): value is Api =>
  Predicate.hasProperty(value, "kind") && value.kind === "Api" && Predicate.hasProperty(value, "group");

const isExternalSystem = (value: unknown): value is Domain.ExternalSystem.Any =>
  Predicate.hasProperty(value, "kind") && value.kind === "ExternalSystem";

const apis: ReadonlyArray<Api> = Array.filter(exported, isApi);

const externalSystems = Array.filter(exported, isExternalSystem);

// Domain's own View.ConsistencyTimeout, which a View read that waits for a write and every command add
// (@alchemy.run/domain/src/ReadRpcs.ts:90-91, Command.ts:348), and CommandIdReused, which every command adds (Command.ts:94-96),
// are declared without a description (@alchemy.run/domain/src/View.ts:39-47). They are the errors this walk lets
// through, by Domain's class, as tools/openapi/test/OnboardingOpenApi.test.ts does by their identifiers.
const isDomainOwn = (ast: SchemaAST.AST) => ast === Domain.ConsistencyTimeout.ast || ast === Domain.CommandIdReused.ast;

const isBlank = (description: string | undefined) =>
  description === undefined || String.isEmpty(String.trim(description));

const undescribed = (blocks: ReadonlyArray<Block>) =>
  Array.map(
    Array.filter(blocks, ({ annotations }) => isBlank(annotations.description)),
    ({ name }) => name,
  );

const requestsOf = (api: Api) => Array.filter(Array.fromIterable(api.group.requests.values()), Rpc.isRpc);

// A command serves one request under its tag, a view one per read as `<View>.<read>`
// (`@alchemy.run/domain/src/ReadRpcs.ts:242-283`); the request is described by the entry it comes from.
const entryDescription = (api: Api, rpc: Rpc.AnyWithProps) =>
  Option.flatMap(
    Array.findFirst(api.serves, (served) =>
      served.kind === "View" ? String.startsWith(`${served.viewName}.`)(rpc._tag) : served.tag === rpc._tag,
    ),
    (served) => Option.fromUndefinedOr(served.annotations.description),
  ).pipe(Option.getOrUndefined);

const membersOf = (ast: SchemaAST.AST): ReadonlyArray<SchemaAST.AST> => {
  if (SchemaAST.isUnion(ast)) {
    return Array.flatMap(ast.types, membersOf);
  }

  return SchemaAST.isNever(ast) ? [] : [ast];
};

// Every typed failure of a request: its own, its stream's, then its middleware's, as Domain's HTTP projection reads them
// (`@alchemy.run/domain/src/Http.ts:125-136`).
const failuresOf = (rpc: Rpc.AnyWithProps) => {
  const streamed: ReadonlyArray<Schema.Top> = RpcSchema.isStreamSchema(rpc.successSchema)
    ? [rpc.successSchema.error]
    : [];

  const middleware: ReadonlyArray<Schema.Top> = Array.map(Array.fromIterable(rpc.middlewares), ({ error }) => error);
  const declared: ReadonlyArray<Schema.Top> = [rpc.errorSchema, ...streamed, ...middleware];

  return Array.dedupe(Array.flatMap(declared, ({ ast }) => membersOf(ast)));
};

const nameOfError = (ast: SchemaAST.AST) => SchemaAST.resolveIdentifier(ast) ?? "(an error without an identifier)";

const undescribedErrors = (errors: ReadonlyArray<Schema.Top>) =>
  Array.map(
    Array.filter(errors, ({ ast }) => isBlank(SchemaAST.resolveDescription(ast))),
    ({ ast }) => nameOfError(ast),
  );

describe("every Api, every request it serves and every error it can answer says what it does", () => {
  it("has a description on each Api and on each entry each request comes from", () => {
    const requests = Array.flatMap(apis, (api) =>
      Array.map(requestsOf(api), (rpc) => ({
        name: `${api.apiName} ${rpc._tag}`,
        annotations: { description: entryDescription(api, rpc) },
      })),
    );

    expect({
      apis: undescribed(Array.map(apis, ({ apiName, annotations }) => ({ name: apiName, annotations }))),
      requests: undescribed(requests),
      counted: { apis: Array.length(apis), requests: Array.length(requests) },
    }).toStrictEqual({ apis: [], requests: [], counted: { apis: 3, requests: 13 } });
  });

  it("has a description on each error, but Domain's own ConsistencyTimeout and CommandIdReused", () => {
    const failures = Array.flatMap(apis, (api) =>
      Array.flatMap(requestsOf(api), (rpc) =>
        Array.map(failuresOf(rpc), (ast) => ({ request: `${api.apiName} ${rpc._tag}`, ast })),
      ),
    );

    const withoutDescription = Array.map(
      Array.filter(failures, ({ ast }) => !isDomainOwn(ast) && isBlank(SchemaAST.resolveDescription(ast))),
      ({ request, ast }) => `${request}: ${nameOfError(ast)}`,
    );

    expect(withoutDescription).toStrictEqual([]);
    expect(Array.length(failures)).toBeGreaterThan(0);
  });
});

describe("every block of the Onboarding model says what it does", () => {
  it("has a description on the model, its aggregate, commands, events, rejections, view, policies and External Systems", () => {
    const [aggregate] = Onboarding.aggregates;
    const commands = Onboarding.commands;
    const declaredRejections: ReadonlyArray<ReadonlyArray<Schema.Top>> = Array.map(commands, ({ rejects }) => rejects);
    const rejections = Array.dedupe(Array.flatten(declaredRejections));

    expect({
      model: undescribed([{ name: Onboarding.modelName, annotations: Onboarding.annotations }]),
      aggregate: undescribed([{ name: aggregate.aggregateName, annotations: aggregate.annotations }]),
      commands: undescribed(Array.map(commands, ({ tag, annotations }) => ({ name: tag, annotations }))),
      events: undescribed(
        Array.map(aggregate.definition.events, ({ tag, annotations }) => ({ name: tag, annotations })),
      ),
      rejections: undescribedErrors(rejections),
      views: undescribed(Array.map(Onboarding.views, ({ viewName, annotations }) => ({ name: viewName, annotations }))),
      policies: undescribed(
        Array.map(Onboarding.definitions.policies, ({ policyName, annotations }) => ({
          name: policyName,
          annotations,
        })),
      ),
      externalSystems: undescribed(
        Array.map(externalSystems, ({ systemName, annotations }) => ({ name: systemName, annotations })),
      ),
      counted: {
        commands: Array.length(commands),
        events: Array.length(aggregate.definition.events),
        rejections: Array.length(rejections),
        policies: Array.length(Onboarding.definitions.policies),
        externalSystems: Array.length(externalSystems),
      },
    }).toStrictEqual({
      model: [],
      aggregate: [],
      commands: [],
      events: [],
      rejections: [],
      views: [],
      policies: [],
      externalSystems: [],
      counted: { commands: 22, events: 19, rejections: 8, policies: 6, externalSystems: 4 },
    });
  });
});
