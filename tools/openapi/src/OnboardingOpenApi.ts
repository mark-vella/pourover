import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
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

/** Directory path relative to the checkout root where committed OpenAPI documents live. */
export const folder = "packages/onboarding/openapi";

const tagOf = (member: SchemaAST.AST): Option.Option<string> =>
  SchemaAST.isObjects(member)
    ? Function.pipe(
        member.propertySignatures,
        Array.findFirst((signature) => signature.name === "_tag"),
        Option.flatMap((signature) =>
          SchemaAST.isLiteral(signature.type) ? Option.some(`${signature.type.literal}`) : Option.none(),
        ),
      )
    : Option.none();

// The `_tag` of each member of a union; a member without one is left out.
const tagsOf = (ast: SchemaAST.AST) =>
  SchemaAST.isUnion(ast) ? Function.pipe(ast.types, Array.map(tagOf), Array.getSomes) : [];

const sameSet = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  Array.length(left) === Array.length(right) && Array.every(left, (item) => Array.contains(right, item));

// The aggregate's state and the country codes occur in most reads; inline, they make the client document 650 KB
// (measured on 2026-11-18). Domain hands OpenApi an encoded copy of each schema, so each is told apart by its members,
// not its identity (effect src/SchemaRepresentation.ts:2548-2590).
const referenceName = (input: SchemaRepresentation.ReferencePolicyInput): string | undefined => {
  if (input.identifier !== undefined) {
    return input.identifier;
  }

  const tags = tagsOf(input.ast);

  if (sameSet(tags, Record.keys(ClientOnboardingState.cases))) {
    return "ClientOnboardingState";
  }

  const literals =
    SchemaAST.isUnion(input.ast) && Array.every(input.ast.types, SchemaAST.isLiteral)
      ? Array.map(input.ast.types, (member) => `${member.literal}`)
      : [];

  return sameSet(literals, CountryCode.literals) ? "CountryCode" : undefined;
};

const options: OpenApi.FromApiOptions = { referencePolicy: referenceName };

/** Record describing one onboarding API's committed OpenAPI document. */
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
  maybeDescription: Option.Option<string>,
): Document => ({
  apiName: api.identifier,
  file: `${folder}/${api.identifier}.json`,
  spec: OpenApi.fromApi(
    api.annotate(
      OpenApi.Description,
      Option.match(maybeDescription, {
        onNone: () => provenance,
        onSome: (description) => `${description} ${provenance}`,
      }),
    ),
    options,
  ),
});

/** Formats a document as two-space indented JSON with a trailing newline. */
export const textOf = (document: Document) =>
  Function.pipe(
    document.spec,
    Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown, { space: 2 })),
    Effect.map((json) => `${json}\n`),
    Effect.orDie,
  );

/**
 * List of generated OpenAPI documents for the onboarding APIs as Domain's HTTP projection would serve them.
 *
 * `toHttpApi` publishes only the requests it is told to (`@alchemy.run/domain/src/Http.ts:61-69`), so each is listed,
 * and the test fails on one an Api serves that is not.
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
    Option.fromNullishOr(ClientOnboardingApi.annotations.description),
  ),
  documentOf(
    DomainHttp.toHttpApi(ClientMaintenanceApi, { expose: ["ResolveAccountResolution"] }).api,
    Option.fromNullishOr(ClientMaintenanceApi.annotations.description),
  ),
  documentOf(
    DomainHttp.toHttpApi(ClientMaintenanceDeletionApi, { expose: ["DeleteClientAccount"] }).api,
    Option.fromNullishOr(ClientMaintenanceDeletionApi.annotations.description),
  ),
];
