import * as Array from "effect/Array";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as String from "effect/String";

import type { BuiltWorker, BundledModule } from "./BuiltWorkers.ts";

// The Workers whose bundle may hold Better Auth. A Worker added to the stack is not on it, so it is refused Better Auth
// until a change lists it here.
export const betterAuthWorkers: ReadonlyArray<string> = ["Auth"];

// Packages that only develop or test an app, refused in every bundle whichever manifest section lists them. None
// belongs in what a deploy ships. `DevToolsVite.plugin` adds the DevTools client only under `vite dev`
// (`repos/effect-ui/packages/ui-devtools/src/node/DevToolsVite.ts:337-339`), so `@effect/ui-devtools` in a bundle means
// the app's own code imports it. Foldkit's two DevTools packages stay listed while its pins remain.
const devToolPackages: ReadonlyArray<string> = [
  "@foldkit/devtools",
  "@foldkit/devtools-mcp",
  "@effect/ui-devtools",
  "@effect/vitest",
  "vitest",
  "happy-dom",
  "@playwright/test",
];

const isBetterAuth = (packageName: string) =>
  packageName === "better-auth" || String.startsWith("@better-auth/")(packageName);

const isTestModule = ({ path, packageName }: BundledModule) =>
  Option.isNone(packageName) &&
  (Array.some(String.split(path, "/"), (segment) => segment === "test" || segment === "testing") ||
    String.includes(".test.")(path));

// The workspace modules of the bundle whose source loads the package or one of its subpaths.
const importersOf = (worker: BuiltWorker, packageName: string) =>
  Function.pipe(
    worker.modules,
    Array.filter((module) => Option.isNone(module.packageName)),
    Array.filter(({ imports }) =>
      Array.some(imports, (specifier) => specifier === packageName || String.startsWith(`${packageName}/`)(specifier)),
    ),
  );

const bundledPackages = (worker: BuiltWorker) =>
  Function.pipe(
    worker.modules,
    Array.map(({ packageName }) => packageName),
    Array.getSomes,
    Array.dedupe,
  );

const shippedPackages = (worker: BuiltWorker, keep: (packageName: string) => boolean) =>
  Function.pipe(
    bundledPackages(worker),
    Array.filter(keep),
    Array.map((packageName) => ({
      worker: worker.worker,
      owner: worker.owner,
      packageName,
      importedBy: Array.map(importersOf(worker, packageName), ({ path }) => path),
    })),
  );

const declaresForRuntime = (worker: BuiltWorker, workspacePackage: string, packageName: string) =>
  Option.exists(Record.get(worker.runtimeDeclarations, workspacePackage), Array.contains(packageName));

// A bundled package that a workspace module imports while that module's own package lists it only in
// `devDependencies`, or not at all. Each importer is judged by its own manifest, so a declaration elsewhere in the
// bundle excuses nothing; a package only third-party code imports is that code's to declare.
const undeclaredImports = (worker: BuiltWorker) =>
  Array.flatMap(bundledPackages(worker), (packageName) =>
    Function.pipe(
      importersOf(worker, packageName),
      Array.groupBy(({ workspacePackage }) => Option.getOrElse(workspacePackage, () => "an unknown package")),
      Record.toEntries,
      Array.filter(([owner]) => !declaresForRuntime(worker, owner, packageName)),
      Array.map(([owner, importers]) => ({
        worker: worker.worker,
        owner,
        packageName,
        importedBy: Array.map(importers, ({ path }) => path),
      })),
    ),
  );

// Development tools in any bundle, and packages a workspace module imports without declaring them for runtime.
export const devOnlyPackages = (workers: ReadonlyArray<BuiltWorker>) =>
  Array.flatMap(workers, (worker) =>
    Array.appendAll(
      shippedPackages(worker, (packageName) => Array.contains(devToolPackages, packageName)),
      Array.filter(undeclaredImports(worker), ({ packageName }) => !Array.contains(devToolPackages, packageName)),
    ),
  );

// Workspace modules from a `test` or `testing` folder, or a `.test.` file.
export const testModules = (workers: ReadonlyArray<BuiltWorker>) =>
  Array.flatMap(workers, ({ worker, modules }) =>
    Function.pipe(
      modules,
      Array.filter(isTestModule),
      Array.map(({ path }) => ({ worker, path })),
    ),
  );

// Better Auth in a Worker that is not listed to serve it.
export const betterAuthLeaks = (workers: ReadonlyArray<BuiltWorker>) =>
  Function.pipe(
    workers,
    Array.filter(({ worker }) => !Array.contains(betterAuthWorkers, worker)),
    Array.flatMap((worker) => shippedPackages(worker, isBetterAuth)),
  );

// The Better Auth packages in each listed Worker, which shows that the census sees what `betterAuthLeaks` looks for.
export const betterAuthServed = (workers: ReadonlyArray<BuiltWorker>) =>
  Function.pipe(
    workers,
    Array.filter(({ worker }) => Array.contains(betterAuthWorkers, worker)),
    Array.map((worker) => ({
      worker: worker.worker,
      betterAuth: Array.isReadonlyArrayNonEmpty(shippedPackages(worker, isBetterAuth)),
    })),
  );

// Workers whose census names no package, which would make every rule above pass without reading anything.
export const unnamedCensus = (workers: ReadonlyArray<BuiltWorker>) =>
  Function.pipe(
    workers,
    Array.filter(({ modules }) => !Array.some(modules, (module) => Option.isSome(module.packageName))),
    Array.map(({ worker }) => worker),
  );
