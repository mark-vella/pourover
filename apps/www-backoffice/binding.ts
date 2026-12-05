import * as Cloudflare from "@alchemy.run/cloudflare";

// Exported so the local tests serve the client build with these same settings (`builtWebsite`).
export const wwwBackofficeSite = {
  rootDir: import.meta.dirname,
  main: "src/worker.ts",
  assets: { notFoundHandling: "single-page-application", runWorkerFirst: ["/api", "/api/*"] },
} satisfies { readonly rootDir: string; readonly main: string; readonly assets: Cloudflare.AssetsConfig };

export const WwwBackoffice = (
  gateway: Cloudflare.Worker,
  compatibility: { readonly date: string },
  access: Cloudflare.WorkerAccessConfig,
) =>
  Cloudflare.Website.Foldkit("WwwBackoffice", {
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
