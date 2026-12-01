/**
 * The resources the `PouroverGithub` stack declares, each constructor with the type it declares. The census test
 * counts their types; a test beside it, which the pr-media cut deletes with the stack, holds the list to the stack's
 * source.
 */
export const githubResources = {
  "GitHub.Secret": "GitHub.Secret",
  "Cloudflare.R2.Bucket": "Cloudflare.R2.Bucket",
  "GitHub.Variable": "GitHub.Variable",
} satisfies Readonly<Record<string, string>>;
