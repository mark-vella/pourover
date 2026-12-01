# Screenshots and videos in pull requests

A pull request that changes something visible shows it inline. `pnpm pr-media`
uploads local screenshots and videos to the public Demos bucket and prints the
Markdown that embeds them. Paste that Markdown into the PR body or a comment.

## 1 Know the bucket

The `Demos` R2 bucket is declared in `apps/infra/src/github.ts`, the
`PouroverGithub` stack. It is public. Its `expire-pr-demos` lifecycle rule
deletes every object under `pr-` 30 days after it was written, so PR media
disappears a month after upload. Re-upload it if an older PR must keep its
pictures. The stack publishes the bucket's name and public URL as the GitHub
Actions variables `DEMO_BUCKET` and `DEMO_BASE_URL`.

## 2 Set the values

The command reads the bucket's name and URL from the environment, through Effect
`Config`. Both come from the repository's Actions variables:

```sh
export DEMO_BUCKET="$(gh variable get DEMO_BUCKET --repo mark-vella/pourover)"
export DEMO_BASE_URL="$(gh variable get DEMO_BASE_URL --repo mark-vella/pourover)"
```

A dry run needs only `DEMO_BASE_URL`. An upload also needs Cloudflare
credentials, which it looks for in this order:

1. `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the environment. A set
   token is used as it is, and the account id must be set beside it. An empty
   token counts as unset, as it does for Alchemy.
2. Otherwise, the Cloudflare login of the selected Alchemy profile, read through
   Alchemy's own resolution (`CloudflareEnvironment.fromProfile` in
   `@alchemy.run/cloudflare`). The profile is `--profile <name>`, else
   `ALCHEMY_PROFILE`, else `default`. Alchemy refreshes an expired OAuth token
   and stores the new one itself. A set `CLOUDFLARE_ACCOUNT_ID` names the
   account; otherwise the profile's account is used, and an empty one counts as
   unset. Alchemy prefers complete Cloudflare credentials in the environment
   over the profile, so a set `CLOUDFLARE_API_KEY` and `CLOUDFLARE_EMAIL` win
   here too. A global API key, from either source, is refused, because the
   command sends only a bearer token.
3. Otherwise, the run fails with `CloudflareCredentialsUnavailable`, which
   carries Alchemy's reason and names both options.

Profiles live in `~/.alchemy`, so every worktree shares the owner's login, and
the default is to use it. Nobody needs the R2 token, and nobody should ask the
owner for one in chat. Sign in once with
`pnpm --filter @pourover/infra exec alchemy profile edit --add Cloudflare`.
Alchemy's basic OAuth scopes include `workers-r2-bucket-item.write`
(`repos/alchemy/packages/cloudflare/src/Auth/OAuthScopes.ts:61-62`). The bearer
goes only to `api.cloudflare.com`; when an OAuth token is about to expire,
Alchemy itself sends the refresh token to `dash.cloudflare.com`. The command
imports `@alchemy.run/cloudflare/Auth/AuthProvider` and
`@alchemy.run/cloudflare/CloudflareEnvironment` through the package's wildcard
export, as of `2.0.0-beta.85`; if an upgrade moves them, `pnpm check` fails.

With `CI` set, Alchemy reads the environment only, as for a deploy
(`repos/alchemy/packages/alchemy/src/Auth/Resolve.ts:67-80`). A CI job has no
profile, so it must set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`, and
`--profile` has no effect there.

The credential is a redacted value. The command sends it only in the
`Authorization` header to `api.cloudflare.com` and never prints or logs it. A
run that does not need it, an explicit token, a dry run or `--help`, never opens
the profile store.

## 3 Run the command

Run it from the repository root, with paths relative to the root or absolute:

```sh
pnpm pr-media --pr 42 --sha "$(git rev-parse HEAD)" shots/390-profile.png shots/1440-profile.png
pnpm pr-media --pr 42 --sha "$(git rev-parse HEAD)" --dry-run shots/390-profile.png
```

- `--pr` is the pull request number and `--sha` the commit the media shows, 7 to
  40 lowercase hex digits. Each file goes to `pr-<pr>/<sha>/<file name>`, so a
  key never changes once written. Every object is sent with
  `Cache-Control: public, max-age=31536000, immutable`.
- Allowed types, by extension: `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.mp4`
  and `.webm`. Anything else is refused, SVG included, because an SVG on a
  public origin can run script. A file name may hold only letters, digits, `.`,
  `-` and `_`, and two files in one call may not share a name. A refusal sends
  nothing.
- `--dry-run` sends nothing. It prints each key and the Markdown.
- Stdout holds only the Markdown, one line per file, so a script may save it
  straight into a PR body. Progress, errors and help go to stderr, `--help`
  included, and a failed run prints nothing on stdout.
- Uploads run one at a time. A non-2xx answer, a redirect included, stops the
  run with `UploadFailed`, which names the key, the status and the keys already
  uploaded. The command never follows a redirect.

## 4 Read the Markdown

- An image is `![<name>](<url>)`.
- GitHub plays inline only videos uploaded to GitHub itself (inferred, not
  measured), so the Markdown links to a video rather than embedding it, as
  cafe's demo comment does (`packages/demos/comment.ts` in `Effect-TS/cafe`). A
  video with a GIF of the same stem in the same call, such as `login.mp4` and
  `login.gif`, is the GIF linked to the video:
  `[![login.mp4](<gif url>)](<video url>)`. The GIF gets no line of its own.
- A video without a GIF is a plain link, `[<name>](<url>)`.

For the www-app, take each screenshot at 390 and 1440 px wide, and record a
video for an interaction.
