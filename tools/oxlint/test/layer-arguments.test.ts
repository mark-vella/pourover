import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import * as String from "effect/String";
import * as Oxc from "oxc-parser";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

// Root AGENTS.md, "Effect design skill and anti-slop rules", "Layers as construction arguments": the skill's
// constructors take only plain values, and the Worker entry constructors are the recorded departure. This test lists
// every function, method and constructor in a workspace's src whose parameter's type names `Layer.Layer`, and holds the
// list equal to the one below, so a new Layer argument fails here until it is recorded. It reads syntax only, so a
// Layer behind a type alias, an interface field or a generic bound, `Layer.Any`, `typeof` a Layer value and a return
// type pass.

type Site = { readonly file: string; readonly name: string };

// The departure: the Worker entry constructors, which take Layers, and whether they move is not decided.
const ENTRY_CONSTRUCTORS: ReadonlyArray<Site> = [
  { file: "apps/backend/src/auth/worker.ts", name: "authWorkerImplementation" },
  { file: "apps/backend/src/auth/worker.ts", name: "composeAuthWorker" },
  { file: "apps/backend/src/backoffice/worker.ts", name: "backofficeGatewayImplementation" },
  { file: "apps/backend/src/onboarding/worker.ts", name: "composeOnboardingWorker" },
  { file: "apps/backend/src/onboarding/worker.ts", name: "onboardingLive" },
  { file: "apps/infra/src/composeAuth.ts", name: "composeAuth" },
];

// Outside the departure, which is written about Worker entry constructors (the owner's default D3 of 2026-11-19). The
// teardown CLI's ReadOnlyAccount and WritingAccount wrap the account Layer they were handed in a nominal class, so that
// no command can run against an account the flags did not confirm. releasing wraps the state store Layer so that one
// destroy plan reads a protect row as destroy, and Destroyer.make takes the providers and that state store as Layers to
// build each stack by name. The www-app helper hosts the onboarding model on Domain.InMemory under a test's Session.
const OUTSIDE_THE_DEPARTURE: ReadonlyArray<Site> = [
  { file: "apps/www-app/src/testing/hostedOnboarding.ts", name: "clientOnInMemory" },
  { file: "tools/teardown/src/Deletion.ts", name: "WritingAccount.constructor" },
  { file: "tools/teardown/src/Deletion.ts", name: "WritingAccount.of" },
  { file: "tools/teardown/src/Destroyer.ts", name: "Destroyer.make" },
  { file: "tools/teardown/src/Destroyer.ts", name: "releasing" },
  { file: "tools/teardown/src/ReadOnly.ts", name: "ReadOnlyAccount.constructor" },
  { file: "tools/teardown/src/ReadOnly.ts", name: "ReadOnlyAccount.of" },
];

type Span = { readonly start: number; readonly end: number };

type Named = Span & { readonly name: string };

const within = (inner: Span, outer: Span): boolean => inner.start >= outer.start && inner.end <= outer.end;

const bySize = Order.mapInput(Order.Number, ({ start, end }: Span) => end - start);

const keyName = (key: Oxc.PropertyKey): Option.Option<string> => {
  if (key.type === "Identifier") {
    return Option.some(key.name);
  }

  return key.type === "PrivateIdentifier" ? Option.some(`#${key.name}`) : Option.none();
};

// The functions in one source whose parameters name `<Layer>.Layer`, where `<Layer>` is a namespace import of
// `effect/Layer`, or `Layer` named from `effect`. Each is named for the innermost binding, class member or property
// that holds it, as `Class.member` inside a class.
const layerTakers = ({ file, source }: { readonly file: string; readonly source: string }) => {
  const parsed = Oxc.parseSync(file, source, {
    lang: String.endsWith(".tsx")(file) ? "tsx" : "ts",
    sourceType: "module",
  });

  const namespaces = new Set<string>();
  let layerTypes: ReadonlyArray<Span> = [];
  let named: ReadonlyArray<Named> = [];
  let classes: ReadonlyArray<Named> = [];
  let parameters: ReadonlyArray<Span & { readonly function: Span }> = [];

  const takeParameters = (fn: Span & { readonly params: ReadonlyArray<Span> }) => {
    parameters = Array.appendAll(
      parameters,
      Array.map(fn.params, (param) => ({
        start: param.start,
        end: param.end,
        function: { start: fn.start, end: fn.end },
      })),
    );
  };

  new Oxc.Visitor({
    ImportDeclaration: (statement) => {
      for (const specifier of statement.specifiers) {
        const isNamespace = specifier.type === "ImportNamespaceSpecifier" && statement.source.value === "effect/Layer";

        const isNamed =
          specifier.type === "ImportSpecifier" &&
          statement.source.value === "effect" &&
          specifier.imported.type === "Identifier" &&
          specifier.imported.name === "Layer";

        if (isNamespace || isNamed) {
          namespaces.add(specifier.local.name);
        }
      }
    },
    TSTypeReference: (reference) => {
      const { typeName } = reference;

      if (
        typeName.type === "TSQualifiedName" &&
        typeName.left.type === "Identifier" &&
        namespaces.has(typeName.left.name) &&
        typeName.right.name === "Layer"
      ) {
        layerTypes = Array.append(layerTypes, { start: reference.start, end: reference.end });
      }
    },
    VariableDeclarator: (declarator) => {
      if (declarator.id.type === "Identifier") {
        named = Array.append(named, { start: declarator.start, end: declarator.end, name: declarator.id.name });
      }
    },
    ClassDeclaration: (declaration) => {
      if (declaration.id !== null) {
        classes = Array.append(classes, { start: declaration.start, end: declaration.end, name: declaration.id.name });
      }
    },
    MethodDefinition: (method) => {
      named = Option.match(keyName(method.key), {
        onNone: () => named,
        onSome: (name) => Array.append(named, { start: method.start, end: method.end, name }),
      });
    },
    PropertyDefinition: (field) => {
      named = Option.match(keyName(field.key), {
        onNone: () => named,
        onSome: (name) => Array.append(named, { start: field.start, end: field.end, name }),
      });
    },
    Property: (property) => {
      named = Option.match(keyName(property.key), {
        onNone: () => named,
        onSome: (name) => Array.append(named, { start: property.start, end: property.end, name }),
      });
    },
    FunctionDeclaration: (fn) => {
      if (fn.id !== null) {
        named = Array.append(named, { start: fn.start, end: fn.end, name: fn.id.name });
      }

      takeParameters(fn);
    },
    FunctionExpression: takeParameters,
    ArrowFunctionExpression: takeParameters,
  }).visit(parsed.program);

  const takers = Array.filter(parameters, (parameter) => Array.some(layerTypes, (type) => within(type, parameter)));

  const nameOf = (fn: Span): string => {
    const holder = Array.head(
      Array.sort(
        Array.filter(named, (each) => within(fn, each)),
        bySize,
      ),
    );

    const member = Option.getOrElse(
      Option.map(holder, ({ name }) => name),
      () => "(anonymous)",
    );

    const owner = Option.flatMap(holder, (each) =>
      Array.head(
        Array.sort(
          Array.filter(classes, (declaration) => within(each, declaration)),
          bySize,
        ),
      ),
    );

    return Option.match(owner, { onNone: () => member, onSome: ({ name }) => `${name}.${member}` });
  };

  return {
    names: Array.dedupe(Array.map(takers, (parameter) => nameOf(parameter.function))),
    errors: Array.map(parsed.errors, (error) => error.message),
  };
};

// A git hook exports GIT_DIR and friends, which would send the call to another repository (copied from
// repositoryLocalEnvironment in tools/proof/src/Git.ts).
const repositoryLocalEnvironment = {
  GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
  GIT_CONFIG: undefined,
  GIT_CONFIG_PARAMETERS: undefined,
  GIT_CONFIG_COUNT: undefined,
  GIT_OBJECT_DIRECTORY: undefined,
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_IMPLICIT_WORK_TREE: undefined,
  GIT_GRAFT_FILE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_NO_REPLACE_OBJECTS: undefined,
  GIT_REPLACE_REF_BASE: undefined,
  GIT_PREFIX: undefined,
  GIT_SHALLOW_FILE: undefined,
  GIT_COMMON_DIR: undefined,
};

// A workspace's src, but its tests, which build what they test from Layers on purpose.
const SCANNED = /^(?:apps|packages|tools)\/[^/]+\/src\/.*\.(?:ts|tsx|mts|cts)$/u;

const TEST = /\.(?:test|spec)\.[cm]?tsx?$/u;

// Every source git does not ignore, tracked or not, so a new file is listed before `git add`.
const sources = Effect.fn("sources")(function* (root: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const command = ChildProcess.make(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "apps", "packages", "tools"],
    { cwd: root, env: { ...repositoryLocalEnvironment, GIT_CEILING_DIRECTORIES: path.dirname(root) }, extendEnv: true },
  );

  const [stdout, exitCode] = yield* Effect.scoped(
    Effect.flatMap(spawner.spawn(command), (handle) =>
      Effect.all([handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode], {
        concurrency: "unbounded",
      }),
    ),
  );

  expect(exitCode).toBe(0);

  const listed = Array.filter(String.split("\0")(stdout), (file) => SCANNED.test(file) && !TEST.test(file));

  return yield* Effect.filter(Array.dedupe(listed), (file) => fs.exists(path.join(root, file)));
});

const key = ({ file, name }: Site) => `${file}#${name}`;

describe("Layers as construction arguments", () => {
  it.layer(NodeServices.layer)((files) => {
    files.effect("only the recorded functions in a workspace's src take a Layer", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* path.fromFileUrl(new URL("../../../", import.meta.url));
        const scanned = yield* sources(root);

        // Parsing every source is the test's main cost, CPU that a busy machine stretched past the timeout. A site
        // names `<Layer>.Layer` in a type, so a source without the text `Layer` holds none and is not parsed.
        const found = yield* Effect.forEach(
          scanned,
          (file) =>
            Effect.map(fs.readFileString(path.join(root, file)), (source) => {
              if (!String.includes("Layer")(source)) {
                return [];
              }

              const { names, errors } = layerTakers({ file, source });

              expect(errors, file).toEqual([]);

              return Array.map(names, (name) => key({ file, name }));
            }),
          { concurrency: 1 },
        );

        const recorded = Array.map(Array.appendAll(ENTRY_CONSTRUCTORS, OUTSIDE_THE_DEPARTURE), key);

        expect(Array.sort(Array.flatten(found), String.Order)).toEqual(Array.sort(recorded, String.Order));
      }),
    );
  });

  it("names each form of a Layer parameter", () => {
    const source = `import * as Layer from "effect/Layer";
import * as L from "effect/Layer";
import * as Effect from "effect/Effect";

export const plain = (layer: Layer.Layer<A>) => layer;
export function declared(layer: L.Layer<A, E, R>) { return layer; }
export const record = ({ providers }: { readonly providers: Layer.Layer<A> }) => providers;
export const traced = Effect.fn("traced")(function* <R>(layer: Layer.Layer<A, never, R>) { return yield* Layer.build(layer); });
export const curried = (main: string, layer: Layer.Layer<A>) => (other: string) => [main, other, layer];
export class Holder {
  private constructor(readonly layer: Layer.Layer<A>) {}
  static readonly of = (layer: Layer.Layer<A>) => new Holder(layer);
  build(layer: Layer.Layer<A>) { return layer; }
}
`;

    expect(layerTakers({ file: "src/forms.ts", source })).toEqual({
      names: ["plain", "declared", "record", "traced", "curried", "Holder.constructor", "Holder.of", "Holder.build"],
      errors: [],
    });
  });

  it("leaves out what the departure does not name", () => {
    const source = `import * as Layer from "effect/Layer";
import * as Other from "./Other.ts";

export const returns = (name: string): Layer.Layer<A> => Layer.empty;
export type Entry = (name: string) => Layer.Layer<A>;
export const aliased = (entry: Entry) => entry;
export const elsewhere = (layer: Other.Layer<A>) => layer;
export const value = Layer.empty;
`;

    expect(layerTakers({ file: "src/kept.ts", source })).toEqual({ names: [], errors: [] });
  });
});
