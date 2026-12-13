/// <reference types="vite/client" />
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import type * as OpenApi from "effect/http-api/OpenApi";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as String from "effect/String";

import * as Domain from "@alchemy.run/domain";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { documents, textOf } from "../src/OnboardingOpenApi.ts";

const regenerate = "pnpm openapi";

// Every Api the onboarding package exports, found by its `kind` (@alchemy.run/domain/src/Api.ts:1108), so a new one
// without a document fails. Vitest expands `import.meta.glob` (vite/types/importMeta.d.ts:29).
const apis = Array.filter(
  Array.flatMap(
    Record.values(
      import.meta.glob<globalThis.Record<string, unknown>>("../../../packages/onboarding/src/**/*.ts", { eager: true }),
    ),
    Record.values,
  ),
  (value): value is { readonly apiName: string; readonly group: { readonly requests: ReadonlyMap<string, unknown> } } =>
    Predicate.hasProperty(value, "kind") &&
    value.kind === "Api" &&
    Predicate.hasProperty(value, "apiName") &&
    Predicate.hasProperty(value, "group"),
);

// The requests each Api serves, by the name `toHttpApi` takes.
const served = Array.map(apis, ({ apiName, group }) => ({
  apiName,
  requests: Array.fromIterable(group.requests.keys()),
}));

const methods: ReadonlyArray<OpenApi.OpenAPISpecMethodName> = [
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
];

// Every operation of a document, in its order, with its method and path.
const operationsOf = (spec: OpenApi.OpenAPISpec) =>
  Array.flatMap(Record.toEntries(spec.paths), ([path, item]) =>
    Array.flatMap(methods, (method) =>
      Array.map(Array.fromNullishOr(item[method]), (operation) => ({
        method: String.toUpperCase(method),
        path,
        operation,
      })),
    ),
  );

// The documents follow the generator's order and the Apis the glob's, so both are compared by name.
const byName = <A extends { readonly apiName: string }>(items: ReadonlyArray<A>) =>
  Array.sortWith(items, ({ apiName }) => apiName, Order.String);

const committed = Effect.fn("committed")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* path.fromFileUrl(new URL("../../../", import.meta.url));

  return yield* fs.readFileString(path.join(root, file));
});

// The first line where the committed text and the generated one part, as `<line>: <committed> -> <generated>`.
const firstDifference = (stored: string, generated: string) => {
  const storedLines = String.split("\n")(stored);
  const generatedLines = String.split("\n")(generated);
  const count = Math.max(Array.length(storedLines), Array.length(generatedLines));

  return Option.map(
    Array.findFirst(
      Array.range(0, count - 1),
      (index) =>
        Array.get(storedLines, index).pipe(Option.getOrUndefined) !==
        Array.get(generatedLines, index).pipe(Option.getOrUndefined),
    ),
    (index) =>
      `${index + 1}: ${Option.getOrElse(Array.get(storedLines, index), () => "(end)")} -> ${Option.getOrElse(Array.get(generatedLines, index), () => "(end)")}`,
  );
};

const operations = (apiName: string) => {
  const named = Array.filter(documents, (document) => document.apiName === apiName);

  return Array.flatMap(named, ({ spec }) =>
    Array.map(operationsOf(spec), ({ method, path, operation }) => `${method} ${path} ${operation.operationId}`),
  );
};

// A response without a description of its own reads as the generator's default, "Error", or as its error's bare
// identifier (effect src/http-api/OpenApi.ts:443-447, :999-1001); neither holds a space, and a sentence does.
const isMessage = (text: string) => String.includes(" ")(text);

describe("the committed OpenAPI documents of the onboarding Apis", () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })((live) => {
    live.effect(`match what Domain generates from the model; regenerate them with \`${regenerate}\``, () =>
      Effect.gen(function* () {
        const files = yield* Effect.forEach(
          documents,
          (document) =>
            Effect.map(
              Effect.all([committed(document.file), textOf(document)], { concurrency: 1 }),
              ([stored, text]) => ({
                file: document.file,
                firstDifference: firstDifference(stored, text),
              }),
            ),
          { concurrency: 1 },
        );

        expect(files, `a committed document differs from the model; run \`${regenerate}\``).toStrictEqual(
          Array.map(documents, ({ file }) => ({ file, firstDifference: Option.none() })),
        );
      }),
    );
  });

  it("publish every Api the package exports, every request each serves, and nothing else", () => {
    expect(
      Array.map(byName(documents), ({ apiName, spec }) => ({
        apiName,
        operations: Array.map(operationsOf(spec), ({ operation }) => operation.operationId),
      })),
    ).toStrictEqual(
      Array.map(byName(served), ({ apiName, requests }) => ({
        apiName,
        operations: Array.map(requests, (request) => `${apiName}.${request}`),
      })),
    );
  });

  it("have exactly these paths and operations", () => {
    expect({
      ClientOnboardingApi: operations("ClientOnboardingApi"),
      ClientMaintenanceApi: operations("ClientMaintenanceApi"),
      ClientMaintenanceDeletionApi: operations("ClientMaintenanceDeletionApi"),
    }).toStrictEqual({
      ClientOnboardingApi: [
        "POST /StartOnboarding ClientOnboardingApi.StartOnboarding",
        "POST /SaveProfile ClientOnboardingApi.SaveProfile",
        "POST /AcceptTerms ClientOnboardingApi.AcceptTerms",
        "POST /Submit ClientOnboardingApi.Submit",
        "POST /StopReminders ClientOnboardingApi.StopReminders",
        "POST /DeleteAccount ClientOnboardingApi.DeleteAccount",
        "GET /ClientProgress/{key} ClientOnboardingApi.ClientProgress.get",
        "GET /ClientProgress/{key}/watch ClientOnboardingApi.ClientProgress.watch",
        "GET /ClientProgress/{key}/events ClientOnboardingApi.ClientProgress.events",
        "GET /ClientProgress/{key}/list ClientOnboardingApi.ClientProgress.list",
        "GET /ClientProgress/{key}/snapshot ClientOnboardingApi.ClientProgress.snapshot",
      ],
      ClientMaintenanceApi: ["POST /ResolveAccountResolution ClientMaintenanceApi.ResolveAccountResolution"],
      ClientMaintenanceDeletionApi: ["POST /DeleteClientAccount ClientMaintenanceDeletionApi.DeleteClientAccount"],
    });
  });

  it("describe every Api, every operation and every error response, but Domain's own ConsistencyTimeout and CommandIdReused", () => {
    const domainOwn = [Domain.ConsistencyTimeout.identifier, Domain.CommandIdReused.identifier];

    const blankApis = Array.filter(documents, ({ spec }) => !isMessage(spec.info.description ?? ""));

    const published = Array.flatMap(documents, ({ spec }) => operationsOf(spec));

    const blankOperations = Array.filter(published, ({ operation }) => !isMessage(operation.description ?? ""));

    const blankErrors = Array.flatMap(published, ({ operation }) =>
      Array.flatMap(Record.toEntries(operation.responses), ([status, { description }]) => {
        const parts = status === "200" ? [] : String.split(" | ")(description);

        return Array.map(
          Array.filter(parts, (part) => !Array.contains(domainOwn, part) && !isMessage(part)),
          (part) => `${operation.operationId} ${status} ${part}`,
        );
      }),
    );

    // A View read that waits for a write and every command add Domain's own View.ConsistencyTimeout
    // (@alchemy.run/domain/src/ReadRpcs.ts:90-91, Command.ts:348), and every command adds CommandIdReused
    // (Command.ts:94-96). Both are declared without a description (@alchemy.run/domain/src/View.ts:39-47), so the
    // generator names each by its identifier. packages/onboarding/test/descriptions.test.ts lets the same classes
    // through.
    expect({
      apis: Array.map(blankApis, ({ apiName }) => apiName),
      operations: Array.map(blankOperations, ({ operation }) => operation.operationId),
      errors: blankErrors,
    }).toStrictEqual({
      apis: [],
      operations: [],
      errors: [],
    });
  });
});
