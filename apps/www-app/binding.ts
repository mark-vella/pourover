import * as Cloudflare from "@alchemy.run/cloudflare";

// Exported so the local tests serve the client build with these same settings (`builtWebsite`).
export const wwwAppSite = {
  rootDir: import.meta.dirname,
  main: "src/worker.ts",
  assets: { notFoundHandling: "single-page-application", runWorkerFirst: ["/api", "/api/*"] },
} satisfies { readonly rootDir: string; readonly main: string; readonly assets: Cloudflare.AssetsConfig };

export const WwwApp = (gateway: Cloudflare.Worker, compatibility: { readonly date: string }) =>
  Cloudflare.Website.Foldkit("WwwApp", {
    ...wwwAppSite,
    compatibility,
    observability: {
      enabled: true,
      logs: { enabled: true, invocationLogs: true },
      redactQueryString: true,
    },
    env: { GATEWAY: gateway },
  });
