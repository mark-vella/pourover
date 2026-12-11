import * as Cloudflare from "@alchemy.run/cloudflare";

/** Static site settings shared between the deployed backoffice Website and local `builtWebsite` tests. */
export const wwwBackofficeSite = {
  rootDir: import.meta.dirname,
  main: "src/worker.ts",
  assets: { notFoundHandling: "single-page-application", runWorkerFirst: ["/api", "/api/*"] },
} satisfies { readonly rootDir: string; readonly main: string; readonly assets: Cloudflare.AssetsConfig };

/** Declares the Access-protected backoffice Website Worker bound to `gateway` with `compatibility`. */
export const WwwBackoffice = (
  gateway: Cloudflare.Worker,
  compatibility: { readonly date: string },
  access: Cloudflare.WorkerAccessConfig,
) =>
  Cloudflare.Website.Vite("WwwBackoffice", {
    // Only the stable workers.dev URL serves the app; a version's own preview URL serves nobody.
    workersDev: { enabled: true, previewsEnabled: false },
    ...wwwBackofficeSite,
    compatibility,
    observability: {
      enabled: true,
      logs: { enabled: true, invocationLogs: true },
      redactQueryString: true,
    },
    access,
    env: { GATEWAY: gateway },
  });
