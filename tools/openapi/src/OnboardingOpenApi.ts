import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import type * as HttpApi from "effect/http-api/HttpApi";
import type * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import type * as SchemaRepresentation from "effect/SchemaRepresentation";

import * as DomainHttp from "@alchemy.run/domain/Http";

import { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import { ClientMaintenanceApi } from "@pourover/onboarding/ClientMaintenanceApi.api";
import { ClientMaintenanceDeletionApi } from "@pourover/onboarding/ClientMaintenanceDeletionApi.api";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { CountryCode } from "@pourover/onboarding/CountryCode";

/** Where the committed documents live, from the checkout's root. */
export const folder = "packages/onboarding/openapi";

const tagOf = (member: SchemaAST.AST): Option.Option<string> =>
  SchemaAST.isObjects(member)
    ? Option.flatMap(
        Array.findFirst(member.propertySignatures, ({ name }) => name === "_tag"),
        ({ type }) => (SchemaAST.isLiteral(type) ? Option.some(`${type.literal}`) : Option.none()),
      )
    : Option.none();

// The `_tag` of each member of a union; a member without one is left out.
const tagsOf = (ast: SchemaAST.AST) => (SchemaAST.isUnion(ast) ? Array.getSomes(Array.map(ast.types, tagOf)) : []);

const sameSet = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  Array.length(left) === Array.length(right) && Array.every(left, (item) => Array.contains(right, item));

// The aggregate's state and the country codes occur in most reads; inline, they make the client document 650 KB
// (measured on 2026-11-18). Domain hands OpenApi an encoded copy of each schema, so each is told apart by its members,
// not its identity (effect src/SchemaRepresentation.ts:2548-2590).
const referenceName = ({ ast, identifier }: SchemaRepresentation.ReferencePolicyInput): string | undefined => {
  if (identifier !== undefined) {
    return identifier;
  }

  const tags = tagsOf(ast);

  if (sameSet(tags, Record.keys(ClientOnboardingState.cases))) {
    return "ClientOnboardingState";
  }

  const literals =
    SchemaAST.isUnion(ast) && Array.every(ast.types, SchemaAST.isLiteral)
      ? Array.map(ast.types, ({ literal }) => `${literal}`)
      : [];

  return sameSet(literals, CountryCode.literals) ? "CountryCode" : undefined;
};

const options: OpenApi.FromApiOptions = { referencePolicy: referenceName };

/** One Api's committed document. */
export type Document = {
  readonly apiName: string;
  readonly file: string;
  readonly spec: OpenApi.OpenAPISpec;
};

// Each document says, where a reader of the file alone sees it, that nothing serves its paths: the Api's own
// description, then this. toHttpApi copies the Api's description onto the HttpApi (@alchemy.run/domain/src/
// Http.ts:463-468), and OpenApi.fromApi writes it to `info.description` (effect src/http-api/OpenApi.ts:382-384).
const provenance =
  "Generated from the Onboarding model by `pnpm openapi`; tools/openapi/test/OnboardingOpenApi.test.ts fails when this file differs from the model. No server serves these paths: clients reach the Api over Effect RPC on one path.";

const documentOf = <Id extends string, Groups extends HttpApiGroup.Top>(
  api: HttpApi.HttpApi<Id, Groups>,
  description: string | undefined,
): Document => ({
  apiName: api.identifier,
  file: `${folder}/${api.identifier}.json`,
  spec: OpenApi.fromApi(
    api.annotate(OpenApi.Description, description === undefined ? provenance : `${description} ${provenance}`),
    options,
  ),
});

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 }));

/** A document's committed text: its JSON, two spaces deep, with a final newline. */
export const textOf = ({ spec }: Document) => Effect.map(encodeJson(spec), (json) => `${json}\n`);

/**
 * Each Api's OpenAPI document, as Domain's HTTP projection would serve it. `toHttpApi` publishes only the requests it
 * is told to (`@alchemy.run/domain/src/Http.ts:61-69`), so each is listed, and the test fails on one an Api serves
 * that is not.
 */
export const documents: ReadonlyArray<Document> = [
  documentOf(
    DomainHttp.toHttpApi(ClientOnboardingApi, {
      expose: [
        "StartOnboarding",
        "SaveProfile",
        "AcceptTerms",
        "Submit",
        "StopReminders",
        "DeleteAccount",
        "ClientProgress.get",
        "ClientProgress.watch",
        "ClientProgress.events",
        "ClientProgress.list",
        "ClientProgress.snapshot",
      ],
    }).api,
    ClientOnboardingApi.annotations.description,
  ),
  documentOf(
    DomainHttp.toHttpApi(ClientMaintenanceApi, { expose: ["ResolveAccountResolution"] }).api,
    ClientMaintenanceApi.annotations.description,
  ),
  documentOf(
    DomainHttp.toHttpApi(ClientMaintenanceDeletionApi, { expose: ["DeleteClientAccount"] }).api,
    ClientMaintenanceDeletionApi.annotations.description,
  ),
];
