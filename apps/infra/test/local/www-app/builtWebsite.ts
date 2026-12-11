import * as Command from "alchemy/Command";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import * as Cloudflare from "@alchemy.run/cloudflare";

type Site = Readonly<{ rootDir: string; main: string; assets: Cloudflare.AssetsConfig }>;

/**
 * Builds a Website's production Vite client and serves it through its own Worker entry on local workerd's asset layer.
 *
 * A local Website normally runs Vite's dev server (`@alchemy.run/cloudflare/src/Workers/Sources/Vite.ts:486-511`),
 * never the client build a deploy uploads. This builds that client with `NODE_ENV=production`
 * (`@alchemy.run/cloudflare/src/Workers/ViteChild.ts:237-243`) into `apps/infra/dist`, outside the app so its dev
 * server does not watch it, and gives the Worker the absolute asset path because local workerd resolves the asset
 * directory against the sidecar's working directory while `_headers` resolves against Alchemy's starting folder.
 */
export const builtWebsite = Effect.fnUntraced(function* (
  id: string,
  site: Site,
  gateway: Cloudflare.Worker,
  compatibility: { readonly date: string },
) {
  const path = yield* Path.Path;
  const directory = path.join(import.meta.dirname, "..", "..", "..", "dist", id);
  const outdir = path.relative(site.rootDir, directory);

  const build = yield* Command.Build(`${id}Build`, {
    command: `pnpm exec vite build --outDir ${outdir} --emptyOutDir`,
    cwd: site.rootDir,
    outdir,
    env: { NODE_ENV: "production" },
    memo: false,
  });

  return yield* Cloudflare.Worker(id, {
    main: path.resolve(site.rootDir, site.main),
    compatibility,
    env: { GATEWAY: gateway },
    assets: Output.map(build.outdir, () => ({ ...site.assets, directory })),
  });
});
