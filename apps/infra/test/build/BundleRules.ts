import * as Array from "effect/Array";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as String from "effect/String";

import type { BuiltWorker, BundledModule } from "./BuiltWorkers.ts";

/** Workers permitted to bundle Better Auth; any other Worker bundling it is flagged as a leak. */
export const betterAuthWorkers: ReadonlyArray<string> = ["Auth"];

type BuiltWorkers = ReadonlyArray<BuiltWorker>;

type ShippedPackage = {
  readonly worker: string;
  readonly owner: string;
  readonly packageName: string;
  readonly importedBy: ReadonlyArray<string>;
};

// Packages that only develop or test an app, refused in every bundle whichever manifest section lists them. None
// belongs in what a deploy ships. `DevToolsVite.plugin` adds the DevTools client only under `vite dev`
// (`repos/effect/packages/ui/devtools/src/node/DevToolsVite.ts:335-337`), so `@effect/ui-devtools` in a bundle means
// the app's own code imports it.
const devToolPackages: ReadonlyArray<string> = [
  "@effect/ui-devtools",
  "@effect/vitest",
  "vitest",
  "happy-dom",
  "@playwright/test",
];

const isBetterAuth = (packageName: string) =>
  packageName === "better-auth" || Function.pipe(packageName, String.startsWith("@better-auth/"));

const isTestModule = (module: BundledModule) =>
  Option.isNone(module.packageName) &&
  (Array.some(String.split(module.path, "/"), (segment) => segment === "test" || segment === "testing") ||
    Function.pipe(module.path, String.includes(".test.")));

// The workspace modules of the bundle whose source loads the package or one of its subpaths.
const importersOf = (worker: BuiltWorker, packageName: string) =>
  Function.pipe(
    worker.modules,
    Array.filter((module) => Option.isNone(module.packageName)),
    Array.filter((module) =>
      Array.some(
        module.imports,
        (specifier) => specifier === packageName || Function.pipe(specifier, String.startsWith(`${packageName}/`)),
      ),
    ),
  );

const bundledPackages = (worker: BuiltWorker) =>
  Function.pipe(
    worker.modules,
    Array.map((module) => module.packageName),
    Array.getSomes,
    Array.dedupe,
  );

const shippedPackages = (worker: BuiltWorker, keep: (packageName: string) => boolean): ReadonlyArray<ShippedPackage> =>
  Function.pipe(
    bundledPackages(worker),
    Array.filter(keep),
    Array.map((packageName) => ({
      worker: worker.worker,
      owner: worker.owner,
      packageName,
      importedBy: Array.map(importersOf(worker, packageName), (module) => module.path),
    })),
  );

const declaresForRuntime = (
  worker: BuiltWorker,
  declaration: { readonly workspacePackage: string; readonly packageName: string },
) =>
  Option.exists(
    Record.get(worker.runtimeDeclarations, declaration.workspacePackage),
    Array.contains(declaration.packageName),
  );

// A bundled package that a workspace module imports while that module's own package lists it only in
// `devDependencies`, or not at all. Each importer is judged by its own manifest, so a declaration elsewhere in the
// bundle excuses nothing; a package only third-party code imports is that code's to declare.
const undeclaredImports = (worker: BuiltWorker): ReadonlyArray<ShippedPackage> =>
  Array.flatMap(bundledPackages(worker), (packageName) =>
    Function.pipe(
      importersOf(worker, packageName),
      Array.groupBy((module) => Option.getOrElse(module.workspacePackage, () => "an unknown package")),
      Record.toEntries,
      Array.filter(([owner]) => !declaresForRuntime(worker, { workspacePackage: owner, packageName })),
      Array.map(([owner, importers]) => ({
        worker: worker.worker,
        owner,
        packageName,
        importedBy: Array.map(importers, (module) => module.path),
      })),
    ),
  );

/** Returns development tools or undeclared runtime package imports found in any built Worker bundle. */
export const devOnlyPackages = (workers: BuiltWorkers) =>
  Array.flatMap(workers, (worker) =>
    Array.appendAll(
      shippedPackages(worker, (packageName) => Array.contains(devToolPackages, packageName)),
      Array.filter(undeclaredImports(worker), (entry) => !Array.contains(devToolPackages, entry.packageName)),
    ),
  );

/** Returns workspace modules originating from `test`, `testing`, or `.test.` paths inside any built Worker bundle. */
export const testModules = (workers: BuiltWorkers) =>
  Array.flatMap(workers, (built) =>
    Function.pipe(
      built.modules,
      Array.filter(isTestModule),
      Array.map((module) => ({ worker: built.worker, path: module.path })),
    ),
  );

/** Returns Better Auth packages bundled into Workers not listed in `betterAuthWorkers`. */
export const betterAuthLeaks = (workers: BuiltWorkers) =>
  Function.pipe(
    workers,
    Array.filter((built) => !Array.contains(betterAuthWorkers, built.worker)),
    Array.flatMap((worker) => shippedPackages(worker, isBetterAuth)),
  );

/** Reports whether each Worker listed in `betterAuthWorkers` actually bundles Better Auth packages. */
export const betterAuthServed = (workers: BuiltWorkers) =>
  Function.pipe(
    workers,
    Array.filter((built) => Array.contains(betterAuthWorkers, built.worker)),
    Array.map((worker) => ({
      worker: worker.worker,
      betterAuth: Array.isReadonlyArrayNonEmpty(shippedPackages(worker, isBetterAuth)),
    })),
  );

/** Returns Worker names whose bundle census identified no package at all. */
export const unnamedCensus = (workers: BuiltWorkers) =>
  Function.pipe(
    workers,
    Array.filter((built) => !Array.some(built.modules, (module) => Option.isSome(module.packageName))),
    Array.map((built) => built.worker),
  );
