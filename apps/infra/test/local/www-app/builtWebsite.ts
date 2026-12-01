import * as Command from "alchemy/Command";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import * as Cloudflare from "@alchemy.run/cloudflare";

type Site = Readonly<{ rootDir: string; main: string; assets: Cloudflare.AssetsConfig }>;

// A local Website runs Vite's dev server (`@alchemy.run/cloudflare/src/Workers/Sources/Vite.ts:486-511`), never the
// client build a deploy uploads. This builds that client as a deploy does, with `NODE_ENV=production`
// (`@alchemy.run/cloudflare/src/Workers/ViteChild.ts:237-243`), and serves it through the Website's own Worker entry and
// asset settings on local workerd's asset layer, which applies the build's `_headers`
// (`@alchemy.run/cloudflare/src/Workers/LocalWorkerProvider.ts:1665-1693`). The output lives in `apps/infra/dist`,
// outside the app, where its dev server does not watch. `Command.Build` splits its command on whitespace, so the
// command holds only a path relative to the app.
export const builtWebsite = Effect.fnUntraced(function* (
  id: string,
  { rootDir, main, assets }: Site,
  gateway: Cloudflare.Worker,
  compatibility: { readonly date: string },
) {
  const path = yield* Path.Path;
  const outdir = path.relative(rootDir, path.join(import.meta.dirname, "..", "..", "..", "dist", id));

  const build = yield* Command.Build(`${id}Build`, {
    command: `pnpm exec vite build --outDir ${outdir} --emptyOutDir`,
    cwd: rootDir,
    outdir,
    env: { NODE_ENV: "production" },
    memo: false,
  });

  return yield* Cloudflare.Worker(id, {
    main: path.resolve(rootDir, main),
    compatibility,
    env: { GATEWAY: gateway },
    assets: { ...assets, directory: build.outdir },
  });
});
