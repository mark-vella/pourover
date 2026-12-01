import * as Alchemy from "alchemy";
import { provideFreshArtifactStore, scopedArtifacts } from "alchemy/Artifacts";
import { InMemoryService, State } from "alchemy/State";
import * as Array from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { type AssetReadResult, readAssets } from "@alchemy.run/cloudflare/Workers/Assets";
import { getCompatibility } from "@alchemy.run/cloudflare/Workers/Compatibility";
import { makeSourceContext, resolveSource } from "@alchemy.run/cloudflare/Workers/Source";

import { MaintenanceCredentialId } from "@pourover/backend/onboarding/maintenance/MaintenanceAdmission";

import { composePourover } from "../../alchemy.run.ts";
import { providers } from "../../src/providers.ts";
import { DeployStage, type StageSettings } from "../../src/StageSettings.ts";
import { evaluated } from "../support/evaluated.ts";
import { runtimeImports } from "./runtimeImports.ts";

// One module of a bundle, as its source map names it, with its path relative to the repository root.
export type BundledModule = {
  readonly path: string;
  readonly packageName: Option.Option<string>;
  readonly packageDirectory: Option.Option<string>;
  // For a workspace module, the name of the workspace package whose folder holds it.
  readonly workspacePackage: Option.Option<string>;
  // For a workspace module whose source the map holds, the specifiers its source loads at runtime.
  readonly imports: ReadonlyArray<string>;
};

// A Website's built Worker and the client files the deploy uploads, keyed by request path.
export type BuiltSite = {
  readonly worker: string;
  readonly directory: string;
  readonly files: ReadonlyArray<string>;
  // The manifest's path prefix, `""` at the origin root, under which Vite's preload list names its files.
  readonly base: string;
  // The deploy's `notFoundHandling` is `single-page-application`, so an unmatched path is answered with the page.
  readonly singlePageApplication: boolean;
};

export type BuiltWorker = {
  readonly worker: string;
  readonly owner: string;
  readonly modules: ReadonlyArray<BundledModule>;
  // For each workspace package with a bundled module, what its manifest declares as dependencies, peers or optional
  // dependencies, so what it may import at runtime.
  readonly runtimeDeclarations: globalThis.Record<string, ReadonlyArray<string>>;
  readonly site: Option.Option<BuiltSite>;
};

// A Website is a Worker built by Vite, client assets included; every other Worker is a Rolldown bundle.
export type WorkerKind = "website" | "server";

// Each entry is a manifest path and its content hash, as the deploy's `readAssets` keys and hashes an upload.
class CensusDiffers extends Schema.TaggedError<CensusDiffers, { readonly brand: unique symbol }>()("CensusDiffers", {
  worker: Schema.String,
  onlyDeployed: Schema.Array(Schema.String),
  onlyInCensus: Schema.Array(Schema.String),
}) {
  override get message() {
    return `The second client build of ${this.worker} differs from the deploy's, so its source maps cannot name what ships. Either a value differs between two production builds of one commit, such as a build time or a random id, so derive it from the commit; or a \`VITE_\` entry of the Website's \`env\` is an Effect, which the deploy evaluates and inlines while the second build gets only string values, so pass it as a string. Only in the deploy's build: ${Array.join(this.onlyDeployed, ", ")}. Only in the second build: ${Array.join(this.onlyInCensus, ", ")}.`;
  }
}

class BuildsTimedOut extends Schema.TaggedError<BuildsTimedOut, { readonly brand: unique symbol }>()("BuildsTimedOut", {
  kind: Schema.String,
  after: Schema.String,
}) {
  override get message() {
    return `The ${this.kind} Workers the stack declares did not finish building within ${this.after}, so the build was interrupted. Run this test file alone, as a busy machine slows every build; raise the bound where the test calls \`builtWorkers\` only when the build itself has grown.`;
  }
}

class SourceUnparsed extends Schema.TaggedError<SourceUnparsed, { readonly brand: unique symbol }>()("SourceUnparsed", {
  path: Schema.String,
  errors: Schema.Array(Schema.String),
}) {
  override get message() {
    return `${this.path} ships in a bundle but does not parse, so the bundle check cannot read what it imports: ${Array.join(this.errors, "; ")}. Correct the syntax it names. If the file is valid as it stands, \`oxc-parser\` in \`pnpm-workspace.yaml\` is older than the syntax; move that pin forward.`;
  }
}

class CensusBuildFailed extends Schema.TaggedError<CensusBuildFailed, { readonly brand: unique symbol }>()(
  "CensusBuildFailed",
  { worker: Schema.String, directory: Schema.String, exitCode: Schema.Finite },
) {
  override get message() {
    return `The second client build of ${this.worker}, \`vite build --sourcemap hidden\` in ${this.directory}, exited with code ${this.exitCode}, so the bundle check cannot name what its client ships. Vite printed the cause above this failure. Run that command in that folder with NODE_ENV=production to reproduce it, and fix what it names.`;
  }
}

class BuildStepMissing extends Schema.TaggedError<BuildStepMissing, { readonly brand: unique symbol }>()(
  "BuildStepMissing",
  { worker: Schema.String, step: Schema.String },
) {
  override get message() {
    return `The bundle check cannot read the build of ${this.worker}: ${this.step}. It builds each Worker as \`prepareAssetsAndBundle\` in \`@alchemy.run/cloudflare/src/Workers/WorkerProvider.ts\` does; if that path changed, follow it in \`buildOne\` in \`apps/infra/test/build/BuiltWorkers.ts\`.`;
  }
}

class FileNotFoundAbove extends Schema.TaggedError<FileNotFoundAbove, { readonly brand: unique symbol }>()(
  "FileNotFoundAbove",
  { start: Schema.String, file: Schema.String, subject: Schema.String },
) {
  override get message() {
    return `No \`${this.file}\` is in ${this.start} or any folder above it, so the bundle check cannot name the package that owns ${this.subject}. If that folder is in the repository, add the missing \`${this.file}\`. If it is outside, a source map names its sources relative to a folder the check does not read them against: find the folder its bundler wrote them against and add it to the bases \`modulesOf\` gets in \`apps/infra/test/build/BuiltWorkers.ts\`.`;
  }
}

class PackageJsonUnreadable extends Schema.TaggedError<PackageJsonUnreadable, { readonly brand: unique symbol }>()(
  "PackageJsonUnreadable",
  { file: Schema.String, cause: Schema.Defect() },
) {
  override get message() {
    return `${this.file} cannot be read as a package manifest: ${globalThis.String(this.cause)}. The bundle check reads it to name a package and what it declares for runtime; make it a JSON object whose \`name\` is a string and whose dependency sections map names to versions.`;
  }
}

const Names = Schema.Record(Schema.String, Schema.String).pipe(Schema.optional);

const PackageJson = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.optional(Schema.String),
    dependencies: Names,
    peerDependencies: Names,
    optionalDependencies: Names,
  }),
);

const SourceMap = Schema.fromJsonString(
  Schema.Struct({
    sources: Schema.Array(Schema.String),
    sourcesContent: Schema.String.pipe(Schema.NullOr, Schema.Array, Schema.optional),
  }),
);

const decodePackageJson = Schema.decodeUnknownEffect(PackageJson);

const decodeSourceMap = Schema.decodeUnknownEffect(SourceMap);

// Every switch the stack reads is on, so it declares every Worker a stage can deploy: the backoffice pair needs both
// variables (`readBackofficeSetup`), the maintenance ingress a `clientMaintenance` row.
// `Required` makes a new optional stage setting a type error here until it is set.
const everySwitchOn: Required<StageSettings> = {
  accountResolution: "retry",
  clientMaintenance: Option.some({
    credentialId: MaintenanceCredentialId.make("bundle-check"),
    expiresAt: DateTime.makeUnsafe("2027-02-01T00:00:00Z"),
  }),
};

// What the compile reads from the environment. `evaluated` sets `MAIL_FROM` too; it is repeated here so this record
// is every key the test sets.
export const switchesSet: globalThis.Record<string, string> = {
  MAIL_FROM: "noreply@example.com",
  BACKOFFICE_OWNER_EMAIL: "owner@example.test",
  BACKOFFICE_ACCESS_ISSUER: "https://pourover-test.cloudflareaccess.com",
};

// The deploy names its stack `Pourover` (alchemy.run.ts), and a bundle carries the stack's name and stage.
const stack = { name: "Pourover", stage: "prod" };

const recording = (keys: Ref.Ref<ReadonlyArray<string>>) => (provider: ConfigProvider.ConfigProvider) =>
  ConfigProvider.make((path) =>
    Ref.update(keys, Array.append(Array.join(Array.map(path, globalThis.String), "."))).pipe(
      Effect.andThen(provider.load(path)),
    ),
  );

// Every Worker the stack declares for one stage, read from the compiled stack rather than from a list, and every config
// key that compile asked for, set or not.
const declaredStack = Effect.fnUntraced(function* (stage: DeployStage) {
  const keys = yield* Ref.make<ReadonlyArray<string>>([]);

  const workers = yield* evaluated(
    Alchemy.Stack(
      stack.name,
      { providers, state: Layer.succeed(State, InMemoryService()) },
      composePourover(everySwitchOn),
    ),
    stage,
    (declared) => Effect.succeed(Array.filter(Record.values(declared.resources), Cloudflare.isWorker)),
    switchesSet,
    recording(keys),
  );

  const configKeys = yield* Ref.get(keys);

  return { stage, workers, configKeys: Array.sort(Array.dedupe(configKeys), String.Order) };
});

// The stack compiled for every deploy stage, with every switch on. The builds below use `prod`.
export const declaredStacks = Effect.forEach(DeployStage.literals, declaredStack, { concurrency: 1 });

type DeclaredWorker = Effect.Success<ReturnType<typeof declaredStack>>["workers"][number];

const kindOf = ({ Props }: DeclaredWorker): WorkerKind => (Props.vite === undefined ? "server" : "website");

// The nearest folder at or above `start` that holds `file`. `subject` names what the folder is looked up for, so a
// failure can name it.
const findUp = (start: string, file: string, subject: string) => {
  const climb: (folder: string) => Effect.Effect<string, FileNotFoundAbove, FileSystem.FileSystem | Path.Path> =
    Effect.fnUntraced(function* (folder) {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const found = yield* fs.exists(path.join(folder, file)).pipe(Effect.orDie);
      const parent = path.dirname(folder);

      if (found) {
        return folder;
      }

      if (parent === folder) {
        return yield* FileNotFoundAbove.make({ start, file, subject });
      }

      return yield* climb(parent);
    });

  return climb(start);
};

const readPackageJson = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(directory, "package.json");

  return yield* fs.readFileString(file).pipe(
    Effect.flatMap(decodePackageJson),
    Effect.mapError((cause) => PackageJsonUnreadable.make({ file, cause })),
  );
});

const runtimeNames = ({
  dependencies,
  peerDependencies,
  optionalDependencies,
}: Effect.Success<ReturnType<typeof readPackageJson>>) =>
  Record.keys({ ...dependencies, ...peerDependencies, ...optionalDependencies });

const nodeModules = "/node_modules/";

// The package an absolute module path belongs to: the name after its last `node_modules`, and that package's folder.
const packageOf = (source: string) =>
  Option.map(String.lastIndexOf(nodeModules)(source), (index) => {
    const start = index + nodeModules.length;
    const segments = String.split(String.slice(start)(source), "/");
    const first = Array.headNonEmpty(segments);
    const second = Option.getOrElse(Array.get(segments, 1), () => "");
    const packageName = String.startsWith("@")(first) ? `${first}/${second}` : first;

    return { packageName, directory: `${String.slice(0, start)(source)}${packageName}` };
  });

// Names each workspace module's workspace package, the nearest package.json above it, and reads what each of those
// packages declares for runtime.
const attributed = Effect.fnUntraced(function* (root: string, modules: ReadonlyArray<BundledModule>) {
  const path = yield* Path.Path;
  const folderOf = (module: BundledModule) => path.dirname(path.join(root, module.path));
  const workspaceModules = Array.filter(modules, (module) => Option.isNone(module.packageName));
  const firstInFolders = Array.dedupeWith(workspaceModules, (a, b) => folderOf(a) === folderOf(b));

  const owners = yield* Effect.forEach(
    firstInFolders,
    (module) =>
      Effect.map(
        findUp(folderOf(module), "package.json", `the bundled module ${module.path}`),
        (directory) => [folderOf(module), directory] as const,
      ),
    { concurrency: 1 },
  );

  const manifests = yield* Effect.forEach(
    Array.dedupe(Array.map(owners, ([, directory]) => directory)),
    (directory) =>
      Effect.map(readPackageJson(directory), (manifest) => ({
        directory,
        name: manifest.name ?? path.relative(root, directory),
        runtime: runtimeNames(manifest),
      })),
    { concurrency: 1 },
  );

  const ownerOf = Record.fromEntries(owners);

  const nameIn = (directory: string) =>
    Option.map(
      Array.findFirst(manifests, (manifest) => manifest.directory === directory),
      ({ name }) => name,
    );

  return {
    modules: Array.map(modules, (module) =>
      Option.isSome(module.packageName)
        ? module
        : { ...module, workspacePackage: Option.flatMap(Record.get(ownerOf, folderOf(module)), nameIn) },
    ),
    runtimeDeclarations: Record.fromEntries(Array.map(manifests, ({ name, runtime }) => [name, runtime] as const)),
  };
});

const asText = (content: string | Uint8Array) =>
  Predicate.isString(content) ? content : new TextDecoder().decode(content);

// The folder a map's sources are relative to: the map's own folder under one of `bases`. A Vite build writes them
// relative to its `--outDir`, except for a worker it bundles in a Rolldown run of its own: `?worker`, `?sharedworker`
// and `new Worker(new URL(…))` (`bundleWorkerEntry`, in the `src/node/plugins/worker.ts` region of Vite's
// `dist/node/chunks/node.js`). That run names no output folder, so Rolldown writes them relative to `dist` in the
// build's working directory, its default `dir` (`crates/rolldown/src/utils/prepare_build_context.rs` in
// rolldown/rolldown). No map records which run wrote it, so each is read against the base under which most of its
// sources exist, the first on a tie.
const sourceFolder = Effect.fnUntraced(function* (
  bases: Array.NonEmptyReadonlyArray<string>,
  map: string,
  sources: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const folders = Array.map(bases, (base) => path.resolve(base, path.dirname(map)));

  if (Array.length(folders) === 1) {
    return Array.headNonEmpty(folders);
  }

  const counted = yield* Effect.forEach(
    folders,
    (folder) =>
      Effect.map(
        Effect.filter(sources, (source) => Effect.orDie(fs.exists(path.resolve(folder, source)))),
        (existing) => ({ folder, existing: Array.length(existing) }),
      ),
    { concurrency: 1 },
  );

  const best = Array.reduce(counted, { folder: Array.headNonEmpty(folders), existing: 0 }, (chosen, next) =>
    next.existing > chosen.existing ? next : chosen,
  );

  return best.folder;
});

const modulesOf = Effect.fnUntraced(function* (
  root: string,
  bases: Array.NonEmptyReadonlyArray<string>,
  maps: ReadonlyArray<{ readonly path: string; readonly content: string }>,
) {
  const path = yield* Path.Path;

  const perMap = yield* Effect.forEach(
    maps,
    (map) =>
      Effect.flatMap(decodeSourceMap(map.content), ({ sources, sourcesContent }) =>
        Effect.flatMap(sourceFolder(bases, map.path, sources), (folder) =>
          Effect.forEach(
            sources,
            (source, index) => {
              const absolute = path.resolve(folder, source);
              const relative = path.relative(root, absolute);
              const owningPackage = packageOf(absolute);

              const content = Function.pipe(
                Option.fromNullishOr(sourcesContent),
                Option.flatMap((contents) => Array.get(contents, index)),
                Option.flatMap(Option.fromNullishOr),
              );

              // Only a workspace module's imports are judged, so only its source is parsed.
              const imports = Option.match(Option.isNone(owningPackage) ? content : Option.none(), {
                onNone: () => Effect.succeed(Array.empty<string>()),
                onSome: (text) =>
                  Effect.mapError(Effect.fromResult(runtimeImports(relative, text)), (errors) =>
                    SourceUnparsed.make({ path: relative, errors }),
                  ),
              });

              return Effect.map(
                imports,
                (loaded) =>
                  ({
                    path: relative,
                    packageName: Option.map(owningPackage, ({ packageName }) => packageName),
                    packageDirectory: Option.map(owningPackage, ({ directory }) => directory),
                    workspacePackage: Option.none(),
                    imports: loaded,
                  }) satisfies BundledModule,
              );
            },
            { concurrency: 1 },
          ),
        ),
      ),
    { concurrency: 1 },
  );

  return Array.flatten(perMap);
});

// The deploy's client build emits no source maps, so a second production build with hidden ones names its modules. It
// counts only when the deploy's own asset reader, run over its output, gives the manifest the deploy uploads: the same
// paths and content hashes, with `_headers`, `_redirects`, `.assetsignore` and what it names left out alike. Otherwise
// it fails with CensusDiffers.
const clientCensus = Effect.fnUntraced(function* (input: {
  readonly worker: string;
  readonly root: string;
  readonly rootDir: string;
  readonly assets: AssetReadResult;
  readonly viteEnv: globalThis.Record<string, string>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const outDir = yield* fs.makeTempDirectoryScoped({ prefix: `pourover-census-${input.worker}-` });

  const command = ChildProcess.make(
    path.join(input.rootDir, "node_modules", ".bin", "vite"),
    ["build", "--sourcemap", "hidden", "--outDir", outDir, "--emptyOutDir", "--logLevel", "error"],
    // NODE_ENV as Alchemy's own build child sets it (`ViteChild.ts:243` in `@alchemy.run/cloudflare/src/Workers`). The
    // test runner's NODE_ENV=test changes the emitted code of the backoffice client (measured). The Website's `VITE_`
    // values reach the deploy as `define`s and this build through its environment, which Vite inlines the same way.
    {
      cwd: input.rootDir,
      env: { ...input.viteEnv, NODE_ENV: "production" },
      extendEnv: true,
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
      // Bounds the release when the build is interrupted, as Alchemy's own build child is killed outright.
      forceKillAfter: "5 seconds",
    },
  );

  const handle = yield* spawner.spawn(command);
  const exitCode = yield* handle.exitCode;

  if (exitCode !== 0) {
    return yield* CensusBuildFailed.make({ worker: input.worker, directory: input.rootDir, exitCode });
  }

  const written = yield* fs.readDirectory(outDir, { recursive: true });
  const isMap = String.endsWith(".map");
  const isFile = (file: string) => Effect.map(fs.stat(path.join(outDir, file)), ({ type }) => type === "File");
  const files = yield* Effect.filter(written, isFile);

  // Source maps are written beside the files, so the census is read with them left out, as an upload never holds them.
  const read = yield* readAssets({
    ...input.assets.config,
    directory: outDir,
    base: input.assets.pathPrefix,
  });

  const entries = (manifest: AssetReadResult["manifest"]) =>
    Function.pipe(
      Record.toEntries(manifest),
      Array.filter(([file]) => !isMap(file)),
      Array.map(([file, { hash }]) => `${file} ${hash}`),
    );

  const deployed = entries(input.assets.manifest);
  const census = entries(read.manifest);
  const onlyDeployed = Array.difference(deployed, census);
  const onlyInCensus = Array.difference(census, deployed);

  if (Array.isReadonlyArrayNonEmpty(onlyDeployed) || Array.isReadonlyArrayNonEmpty(onlyInCensus)) {
    return yield* CensusDiffers.make({ worker: input.worker, onlyDeployed, onlyInCensus });
  }

  const maps = yield* Effect.forEach(
    Array.filter(files, isMap),
    (file) => Effect.map(fs.readFileString(path.join(outDir, file)), (content) => ({ path: file, content })),
    { concurrency: 1 },
  );

  // The census runs Vite in the Website's folder, as the deploy does, so a worker's map is relative to its `dist`.
  return yield* modulesOf(input.root, [outDir, path.join(input.rootDir, "dist")], maps);
});

// The `VITE_` entries of a Website's `env` that the deploy's client build inlines as `import.meta.env.*`, in the form it
// inlines them: a string as it is, a `Redacted` string unwrapped (`resolveViteEnv` and `getDefine` in
// `@alchemy.run/cloudflare/src/Workers/Sources/Vite.ts`). An Output is neither, and the in-memory compile leaves it
// unresolved, so neither build inlines it.
const inlinedViteEnv = (env: globalThis.Record<string, unknown> | undefined) =>
  Function.pipe(
    Record.toEntries(env ?? {}),
    Array.filter(([key]) => String.startsWith("VITE_")(key)),
    Array.flatMap(([key, value]) =>
      Function.pipe(
        Predicate.isString(value)
          ? Option.some(value)
          : Option.map(Option.liftPredicate(value, Redacted.isRedacted), Redacted.value),
        Option.filter(Predicate.isString),
        Option.map((text) => [key, text] as const),
        Array.fromOption,
      ),
    ),
    Record.fromEntries,
  );

// Builds one Worker as `WorkerProvider` does before an upload: the source its props resolve to, built with the context
// the provider derives (`prepareAssetsAndBundle` in `@alchemy.run/cloudflare/src/Workers/WorkerProvider.ts`).
const buildOne = Effect.fnUntraced(function* (declared: DeclaredWorker) {
  const path = yield* Path.Path;
  const props = declared.Props;
  const worker = declared.LogicalId;

  const source = yield* resolveSource(props);

  const context = makeSourceContext({
    id: worker,
    fqn: declared.FQN,
    workerName: `${stack.name}-${stack.stage}-${worker}`,
    props,
    compatibility: getCompatibility(props),
    stack,
  });

  const output = yield* source.build(context);

  const bundle = yield* Effect.mapError(Effect.fromNullishOr(output.bundle), () =>
    BuildStepMissing.make({ worker, step: "the build returned no bundle" }),
  );

  const entry = yield* Effect.mapError(Effect.fromOption(Array.head(bundle.files)), () =>
    BuildStepMissing.make({ worker, step: "its bundle holds no file" }),
  );

  const viteRoot = Option.flatMap(Option.fromNullishOr(props.vite), ({ rootDir }) => Option.fromNullishOr(rootDir));
  const main = Option.fromNullishOr(props.main);

  // An Effect Worker's `main` is a file URL; a plain Worker's is a path, which Alchemy resolves from the working directory.
  const entryPath = (file: string) =>
    String.startsWith("file:")(file) ? path.fromFileUrl(new URL(file)) : Effect.succeed(path.resolve(file));

  // Rolldown bundles from the nearest package.json above the entry and names sources from its `dist`
  // (`findCwdForBundle` in `alchemy/src/Bundle/TempRoot.ts`); a Vite build names them from its root.
  const start = yield* Option.match(viteRoot, {
    onNone: () =>
      Effect.fromOption(main).pipe(
        Effect.mapError(() =>
          BuildStepMissing.make({ worker, step: "its props name neither `vite.rootDir` nor `main`" }),
        ),
        Effect.flatMap(entryPath),
        Effect.map(path.dirname),
      ),
    onSome: Effect.succeed,
  });

  const ownerDirectory = yield* findUp(start, "package.json", `the Worker ${worker}`);
  const owner = yield* readPackageJson(ownerDirectory);
  const root = yield* findUp(ownerDirectory, "pnpm-workspace.yaml", `the Worker ${worker}'s package`);
  const base = Option.isSome(viteRoot) ? ownerDirectory : path.join(ownerDirectory, "dist");

  const maps = Function.pipe(
    bundle.files,
    Array.filter((file) => String.endsWith(".map")(file.path)),
    Array.map((file) => ({ path: file.path, content: asText(file.content) })),
  );

  const serverModules = yield* modulesOf(root, [base], maps);
  const assets = Option.fromNullishOr(output.assets);

  const clientModules = yield* Option.match(assets, {
    onNone: () => Effect.succeed(Array.empty<BundledModule>()),
    onSome: (built) =>
      clientCensus({ worker, root, rootDir: ownerDirectory, assets: built, viteEnv: inlinedViteEnv(props.env) }),
  });

  const { modules, runtimeDeclarations } = yield* attributed(root, Array.appendAll(serverModules, clientModules));

  return {
    worker,
    owner: owner.name ?? ownerDirectory,
    modules,
    runtimeDeclarations,
    site: Option.map(assets, ({ directory, manifest, pathPrefix, config }) => ({
      worker: path.join(ownerDirectory, entry.path),
      directory,
      files: Record.keys(manifest),
      base: pathPrefix,
      singlePageApplication: config?.notFoundHandling === "single-page-application",
    })),
  } satisfies BuiltWorker;
});

const buildAll = Effect.fnUntraced(function* (kind: WorkerKind) {
  const { workers } = yield* declaredStack("prod");

  return yield* Effect.forEach(
    Array.filter(workers, (declared) => kindOf(declared) === kind),
    (declared) =>
      buildOne(declared).pipe(
        // oxlint-disable-next-line effecttsgo/strict-effect-provide -- each Worker builds in its own artifact scope, as the deploy gives each resource one (`scopedArtifacts` in `alchemy/src/Artifacts.ts`).
        Effect.provide(scopedArtifacts(declared.FQN)),
        Effect.scoped,
      ),
    { concurrency: 4 },
  );
}, provideFreshArtifactStore);

// Every Worker of one kind that the stack declares, built as its deploy builds it, and interrupted after `within`, which
// releases its child processes and temporary folders.
export const builtWorkers = (kind: WorkerKind, within: Duration.Input) =>
  buildAll(kind).pipe(
    Effect.timeoutOrElse({
      duration: within,
      orElse: () =>
        Effect.fail(BuildsTimedOut.make({ kind, after: Duration.format(Duration.fromInputUnsafe(within)) })),
    }),
  );
