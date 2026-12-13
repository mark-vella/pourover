import * as Cloudflare from "@alchemy.run/cloudflare";

/** Site configuration that serves the built client with SPA fallback and routes `/api` to the Worker, shared with local `builtWebsite` tests. */
export const wwwAppSite = {
  rootDir: import.meta.dirname,
  main: "src/worker.ts",
  assets: { notFoundHandling: "single-page-application", runWorkerFirst: ["/api", "/api/*"] },
} satisfies { readonly rootDir: string; readonly main: string; readonly assets: Cloudflare.AssetsConfig };

/** Declares the Cloudflare Website binding for the client web app backed by the given gateway Worker. */
export const WwwApp = (gateway: Cloudflare.Worker, compatibility: { readonly date: string }) =>
  Cloudflare.Website.Vite("WwwApp", {
    // Only the stable workers.dev URL serves the app; a version's own preview URL serves nobody.
    workersDev: { enabled: true, previewsEnabled: false },
    ...wwwAppSite,
    compatibility,
    observability: {
      enabled: true,
      logs: { enabled: true, invocationLogs: true },
      redactQueryString: true,
    },
    env: { GATEWAY: gateway },
  });
