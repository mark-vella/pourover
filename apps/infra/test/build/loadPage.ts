import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import type { BuiltSite } from "./BuiltWorkers.ts";

export type PageLoad = {
  readonly scripts: ReadonlyArray<string>;
  readonly loaded: ReadonlyArray<string>;
  readonly missing: ReadonlyArray<{ readonly path: string; readonly from: string; readonly status: number }>;
};

type Fetcher = { readonly fetch: (request: Request) => Promise<Response> };

// The Website Workers' own `Env` (`src/worker.ts` in each `www-*` app).
type WebsiteEnv = { readonly ASSETS: Fetcher; readonly GATEWAY: Fetcher };

type Fetch = (request: Request, env: WebsiteEnv) => Promise<Response>;

const origin = "https://pourover.example";

class PageRequestFailed extends Schema.TaggedError<PageRequestFailed, { readonly brand: unique symbol }>()(
  "PageRequestFailed",
  { worker: Schema.String, path: Schema.String, cause: Schema.Defect() },
) {
  override get message() {
    return `The built Website Worker ${this.worker} failed on ${this.path}: ${globalThis.String(this.cause)}. The page check imports it and serves each built page through its default export's \`fetch\`, as the deploy runs it; fix the Worker so it imports in Node and answers that request.`;
  }
}

const isFetch = (value: unknown): value is Fetch => Predicate.isFunction(value);

const captured = (pattern: RegExp, text: string) =>
  Function.pipe(
    Array.fromIterable(String.matchAll(pattern)(text)),
    Array.map(([, reference]) => Option.fromNullishOr(reference)),
    Array.getSomes,
  );

type Reference = { readonly path: string; readonly navigation: boolean };

// A document a browser opens is a navigation: a link a person follows (`<a>`, `<area>`), a frame (`<iframe>`), and a
// `<link>` to another version of the page or to the next page (`rel` of `alternate`, `canonical` or `prefetch`).
// Every other reference loads a resource.
const navigationRels = ["alternate", "canonical", "prefetch"];

const isNavigation = (tag: string, attributes: string) =>
  Array.contains(["a", "area", "iframe"], tag) ||
  (tag === "link" &&
    Function.pipe(
      String.match(/\brel\s*=\s*["']([^"']*)["']/iu)(attributes),
      Option.flatMap((match) => Array.get(match, 1)),
      Option.exists((rel) =>
        Array.some(String.split(String.toLowerCase(rel), /\s+/u), (value) => Array.contains(navigationRels, value)),
      ),
    ));

const htmlReferences = (html: string) =>
  Array.flatMap(Array.fromIterable(String.matchAll(/<([a-z][\w-]*)\b([^>]*)>/giu)(html)), ([, tag, attributes]) =>
    Array.map(captured(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gu, attributes ?? ""), (reference) => ({
      reference,
      navigation: isNavigation(String.toLowerCase(tag ?? ""), attributes ?? ""),
    })),
  );

// A path whose last segment has a file extension names a file, so a navigation to it is checked as a file: the
// fallback would answer a missing `/brochure.pdf` with the page.
const namesFile = (pathname: string) =>
  Option.exists(Array.last(String.split(pathname, "/")), (segment) => /\.[^.]+$/u.test(segment));

// Attribute values in the built HTML; in the built JavaScript, relative specifiers of a static or dynamic import, in
// any of the three quotes, and the files of Vite's preload list (`__vite__mapDeps`), which names the chunks and CSS a
// dynamic import loads relative to the site's base; and `url(...)` in the built CSS. A bare specifier cannot load in a
// browser, and minified code holds them in strings, so JavaScript counts only relative ones.
const references = (path: string, text: string, base: string): ReadonlyArray<Reference> => {
  const resource = (reference: string) => ({ reference, navigation: false });

  const relativeToPage = String.endsWith(".css")(path)
    ? Array.map(captured(/url\(\s*["']?([^"')]+)["']?\s*\)/gu, text), resource)
    : String.endsWith(".js")(path)
      ? Array.map(captured(/\b(?:from|import)\s*\(?\s*["'`](\.{0,2}\/[\w./-]+\.(?:m?js|css))["'`]/gu, text), resource)
      : htmlReferences(text);

  const preloaded = String.endsWith(".js")(path)
    ? Array.flatMap(captured(/__vite__mapDeps=[^[]*\[([^\]]*)\]/gu, text), (list) =>
        captured(/["'`]([^"'`]+)["'`]/gu, list),
      )
    : [];

  return Function.pipe(
    Array.appendAll(
      Array.map(relativeToPage, ({ reference, navigation }) => ({
        url: new URL(reference, `${origin}${path}`),
        navigation,
      })),
      Array.map(preloaded, (reference) => ({ url: new URL(reference, `${origin}${base}/`), navigation: false })),
    ),
    Array.filter(({ url }) => url.origin === origin),
    Array.map(({ url, navigation }) => ({ path: url.pathname, navigation: navigation && !namesFile(url.pathname) })),
    // A path both linked and loaded is checked as a resource, which the fallback does not answer.
    Array.sort(Order.mapInput(Order.Boolean, ({ navigation }: Reference) => navigation)),
    Array.dedupeWith((a, b) => a.path === b.path),
  );
};

// A request path as Cloudflare's asset worker matches it against the manifest: each segment decoded, kept as sent when
// it does not decode, and repeated slashes folded (`decodePath` in
// `repos/alchemy/packages/cloudflare-runtime/src/internal/workers-shared/workers/asset-worker/src/handler.ts`).
const decodedPath = (pathname: string) =>
  Function.pipe(
    String.split(pathname, "/"),
    Array.map((segment) =>
      Option.getOrElse(Option.liftThrowable(globalThis.decodeURIComponent)(segment), () => segment),
    ),
    Array.join("/"),
    String.replaceAll(/\/+/gu, "/"),
  );

const moduleScripts = (html: string) =>
  Function.pipe(
    Array.fromIterable(String.matchAll(/<script\b[^>]*\btype\s*=\s*["']module["'][^>]*>/gu)(html)),
    Array.map(([tag]) => Option.fromNullishOr(/\bsrc\s*=\s*["']([^"']+)["']/u.exec(tag)?.[1])),
    Array.getSomes,
  );

// Loads `/` through the site's built Worker, with an ASSETS binding that serves only the files the deploy uploads,
// then every file the page references, transitively. A browser is not needed to find a missing file.
export const loadPage = Effect.fnUntraced(function* (site: BuiltSite) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const uploaded = yield* Effect.forEach(
    site.files,
    (file) => Effect.map(fs.readFile(path.join(site.directory, file)), (bytes) => [file, bytes] as const),
    { concurrency: 1 },
  );

  const files = Record.fromEntries(uploaded);

  // Cloudflare's default `html_handling`, `auto-trailing-slash`, serves `/` from `/index.html`.
  const uploadedAt = (pathname: string) =>
    Option.orElse(Record.get(files, pathname), () =>
      String.endsWith("/")(pathname) ? Record.get(files, `${pathname}index.html`) : Option.none(),
    );

  // Cloudflare's `single-page-application` handling answers every unmatched path with the page (`notFound` in the asset
  // worker's `handler.ts`). Here only a navigation gets it: a script, a style or an icon answered with the page is still
  // a missing file, though Cloudflare answers it 200.
  const fallback = (request: Request) =>
    site.singlePageApplication && request.headers.get("Sec-Fetch-Mode") === "navigate"
      ? Record.get(files, `${site.base}/index.html`)
      : Option.none();

  const assets: Fetcher = {
    fetch: (request: Request) =>
      Promise.resolve(
        Function.pipe(
          uploadedAt(decodedPath(new URL(request.url).pathname)),
          Option.orElse(() => fallback(request)),
          Option.match({
            onNone: () => new Response("not uploaded", { status: 404 }),
            onSome: (bytes) => new Response(bytes, { status: 200 }),
          }),
        ),
      ),
  };

  const gateway: Fetcher = { fetch: () => Promise.resolve(new Response("gateway", { status: 502 })) };
  const url = yield* path.toFileUrl(site.worker);

  const loaded: unknown = yield* Effect.tryPromise({
    try: () => import(url.href),
    catch: (cause) => PageRequestFailed.make({ worker: site.worker, path: "the module itself", cause }),
  });

  const fetch = yield* Function.pipe(
    Option.liftPredicate(loaded, Predicate.hasProperty("default")),
    Option.map(({ default: worker }) => worker),
    Option.filter(Predicate.hasProperty("fetch")),
    Option.map(({ fetch: handler }) => handler),
    Option.filter(isFetch),
    Effect.fromOption,
    Effect.mapError(() =>
      PageRequestFailed.make({ worker: site.worker, path: "the module itself", cause: "it exports no `fetch`" }),
    ),
  );

  const failedAt = (pathname: string) => (cause: unknown) =>
    PageRequestFailed.make({ worker: site.worker, path: pathname, cause });

  const get = ({ path: pathname, navigation }: Reference) =>
    Effect.flatMap(
      Effect.tryPromise({
        try: () =>
          fetch(new Request(`${origin}${pathname}`, { headers: navigation ? { "Sec-Fetch-Mode": "navigate" } : {} }), {
            ASSETS: assets,
            GATEWAY: gateway,
          }),
        catch: failedAt(pathname),
      }),
      (response) =>
        response instanceof Response
          ? Effect.map(Effect.tryPromise({ try: () => response.text(), catch: failedAt(pathname) }), (text) => ({
              status: response.status,
              text,
            }))
          : Effect.fail(failedAt(pathname)("it answered with something other than a Response")),
    );

  const crawl = (
    pending: ReadonlyArray<Reference & { readonly from: string }>,
    checked: ReadonlyArray<Reference>,
    page: PageLoad,
  ): Effect.Effect<PageLoad, PageRequestFailed> =>
    Option.match(Array.head(pending), {
      onNone: () => Effect.succeed(page),
      onSome: (next) =>
        Effect.flatMap(get(next), ({ status, text }) => {
          const seen = Array.append(page.loaded, next.path);
          const done = Array.append(checked, next);
          const rest = Array.drop(pending, 1);

          if (status !== 200) {
            const { path: missingPath, from } = next;

            return crawl(rest, done, {
              ...page,
              loaded: seen,
              missing: Array.append(page.missing, { path: missingPath, from, status }),
            });
          }

          // A path already requested or queued is skipped, unless the fallback may have answered it as a navigation
          // and it is now loaded as a resource, which the fallback does not answer.
          const found = Function.pipe(
            references(next.path, text, site.base),
            Array.filter(
              (reference) =>
                !Array.some(
                  Array.appendAll(done, rest),
                  (earlier) =>
                    earlier.path === reference.path &&
                    (reference.navigation || !earlier.navigation || !site.singlePageApplication),
                ),
            ),
            Array.map((reference) => ({ ...reference, from: next.path })),
          );

          const scripts = next.path === "/" ? moduleScripts(text) : page.scripts;

          return crawl(Array.appendAll(rest, found), done, { ...page, scripts, loaded: seen });
        }),
    });

  return yield* crawl([{ path: "/", navigation: true, from: "the address bar" }], [], {
    scripts: [],
    loaded: [],
    missing: [],
  });
});
