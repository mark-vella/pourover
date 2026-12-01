import * as Auth from "alchemy/Auth";
import * as Array from "effect/Array";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as CloudflareAuthProvider from "@alchemy.run/cloudflare/Auth/AuthProvider";
import * as CloudflareEnvironment from "@alchemy.run/cloudflare/CloudflareEnvironment";

export const PrNumber = Schema.Int.check(Schema.isGreaterThan(0)).pipe(Schema.brand("PrNumber"));

export type PrNumber = typeof PrNumber.Type;

export const CommitSha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{7,40}$/)).pipe(Schema.brand("CommitSha"));

export type CommitSha = typeof CommitSha.Type;

export class MediaRefused extends Schema.TaggedError<MediaRefused, { readonly brand: unique symbol }>()(
  "MediaRefused",
  {
    path: Schema.String,
    reason: Schema.Literals(["unsupported-type", "unsafe-name", "duplicate-name"]),
  },
) {
  override get message() {
    return `Media refused (${this.reason}): ${this.path}`;
  }
}

export class MediaUnreadable extends Schema.TaggedError<MediaUnreadable, { readonly brand: unique symbol }>()(
  "MediaUnreadable",
  { path: Schema.String },
) {
  override get message() {
    return `Media unreadable: ${this.path}`;
  }
}

/** `status` is absent when no answer arrived. `uploaded` lists the keys this run had already written. */
export class UploadFailed extends Schema.TaggedError<UploadFailed, { readonly brand: unique symbol }>()(
  "UploadFailed",
  {
    key: Schema.String,
    status: Schema.optionalKey(Schema.Int),
    uploaded: Schema.Array(Schema.String),
  },
) {
  override get message() {
    const answer = this.status === undefined ? "no answer" : `status ${this.status}`;
    const uploaded = this.uploaded.length === 0 ? "none" : Array.join(this.uploaded, ", ");

    return `Upload failed for ${this.key} (${answer}); already uploaded: ${uploaded}`;
  }
}

export class CloudflareCredentialsUnavailable extends Schema.TaggedError<
  CloudflareCredentialsUnavailable,
  { readonly brand: unique symbol }
>()("CloudflareCredentialsUnavailable", { detail: Schema.String }) {
  override get message() {
    return `Cloudflare credentials unavailable (${this.detail}). Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, or sign in to Cloudflare in an Alchemy profile outside CI.`;
  }
}

type MediaKind = "image" | "video";

const mediaTypes: Record.ReadonlyRecord<string, { readonly contentType: string; readonly kind: MediaKind }> = {
  ".png": { contentType: "image/png", kind: "image" },
  ".jpg": { contentType: "image/jpeg", kind: "image" },
  ".jpeg": { contentType: "image/jpeg", kind: "image" },
  ".gif": { contentType: "image/gif", kind: "image" },
  ".webp": { contentType: "image/webp", kind: "image" },
  ".mp4": { contentType: "video/mp4", kind: "video" },
  ".webm": { contentType: "video/webm", kind: "video" },
};

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const CACHE_CONTROL = "public, max-age=31536000, immutable";

type Media = {
  readonly path: string;
  readonly name: string;
  readonly stem: string;
  readonly extension: string;
  readonly key: string;
  readonly contentType: string;
  readonly kind: MediaKind;
};

export type PublishOptions = {
  readonly pr: PrNumber;
  readonly sha: CommitSha;
  readonly files: ReadonlyArray<string>;
  readonly dryRun: boolean;
};

const toMedia = Effect.fnUntraced(function* (options: PublishOptions) {
  const path = yield* Path.Path;

  return yield* Effect.forEach(
    options.files,
    (file) => {
      const name = path.basename(file);
      const extension = String.toLowerCase(path.extname(name));

      if (!SAFE_NAME.test(name)) {
        return Effect.fail(MediaRefused.make({ path: file, reason: "unsafe-name" }));
      }

      return Option.match(Record.get(mediaTypes, extension), {
        onNone: () => Effect.fail(MediaRefused.make({ path: file, reason: "unsupported-type" })),
        onSome: ({ contentType, kind }) =>
          Effect.succeed<Media>({
            path: file,
            name,
            stem: String.slice(0, name.length - extension.length)(name),
            extension,
            key: `pr-${options.pr}/${options.sha}/${name}`,
            contentType,
            kind,
          }),
      });
    },
    { concurrency: 1 },
  );
});

const refuseDuplicates = (media: ReadonlyArray<Media>) =>
  Option.match(
    Array.findFirst(
      media,
      (item, index) =>
        !Option.contains(
          Array.findFirstIndex(media, ({ name }) => name === item.name),
          index,
        ),
    ),
    {
      onNone: () => Effect.succeed(media),
      onSome: (duplicate) => Effect.fail(MediaRefused.make({ path: duplicate.path, reason: "duplicate-name" })),
    },
  );

const toMarkdown = (baseUrl: URL, media: ReadonlyArray<Media>): ReadonlyArray<string> => {
  const base = String.endsWith("/")(baseUrl.href) ? baseUrl.href : `${baseUrl.href}/`;
  const urlOf = (item: Media) => `${base}${item.key}`;

  const posterOf = (video: Media) =>
    Array.findFirst(media, (item) => item.extension === ".gif" && item.stem === video.stem);

  const hasVideo = (gif: Media) => Array.some(media, (item) => item.kind === "video" && item.stem === gif.stem);

  return Array.flatMap(media, (item) => {
    if (item.kind === "video") {
      return [
        Option.match(posterOf(item), {
          onNone: () => `[${item.name}](${urlOf(item)})`,
          onSome: (gif) => `[![${item.name}](${urlOf(gif)})](${urlOf(item)})`,
        }),
      ];
    }

    return item.extension === ".gif" && hasVideo(item) ? [] : [`![${item.name}](${urlOf(item)})`];
  });
};

/** Fetch without following redirects, so a 3xx answer fails the upload with its own status. */
export const UploadHttpClient = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(FetchHttpClient.RequestInit)({ redirect: "manual" })),
);

const profileEnvironment = CloudflareEnvironment.fromProfile().pipe(
  Layer.provide(CloudflareAuthProvider.CloudflareAuth),
  Layer.provide(
    Layer.mergeAll(
      Layer.sync(Auth.AuthProviders, () => ({})),
      Auth.ProfileStoreLive,
      Auth.CredentialsStoreLive,
    ),
  ),
);

/**
 * The selected Alchemy profile's Cloudflare credentials. Nothing is built until an upload asks for them,
 * because `ProfileStoreLive` creates the profile directory when built (`alchemy/src/Auth/Profile.ts:218-227`).
 */
export const AlchemyProfileCredentials = Layer.effect(
  CloudflareEnvironment.CloudflareEnvironment,
  Auth.deferUntilFirstUse(
    CloudflareEnvironment.CloudflareEnvironment.use((resolve) => resolve).pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- building the profile store on first use keeps the explicit-token path and dry runs off ~/.alchemy.
      Effect.provide(profileEnvironment),
      Auth.orDieCredentialsUnavailable("Cloudflare"),
    ),
  ),
);

type R2Access = { readonly accountId: string; readonly token: Redacted.Redacted };

const ExplicitToken = Config.Redacted("CLOUDFLARE_API_TOKEN").pipe(
  Config.option,
  Config.map(Option.filter((token) => Redacted.value(token) !== "")),
);

const AccountIdOverride = Config.String("CLOUDFLARE_ACCOUNT_ID").pipe(
  Config.option,
  Config.map(Option.filter((accountId) => accountId !== "")),
);

const profileAccess = Effect.fnUntraced(function* () {
  const resolve = yield* CloudflareEnvironment.CloudflareEnvironment;

  const credentials = yield* Effect.catchDefect(resolve, (defect) =>
    Schema.is(Auth.CredentialsUnavailable)(defect)
      ? Effect.fail(CloudflareCredentialsUnavailable.make({ detail: defect.message }))
      : Effect.die(defect),
  );

  const accountIdOverride = yield* AccountIdOverride;
  const accountId = Option.getOrElse(accountIdOverride, () => credentials.accountId);

  return yield* Match.value(credentials).pipe(
    Match.when({ type: "apiToken" }, ({ apiToken }) => Effect.succeed<R2Access>({ accountId, token: apiToken })),
    Match.when({ type: "oauth" }, ({ accessToken }) => Effect.succeed<R2Access>({ accountId, token: accessToken })),
    Match.when({ type: "apiKey" }, () =>
      Effect.fail(
        CloudflareCredentialsUnavailable.make({
          detail:
            "the resolved credentials are a global API key (from the profile or from CLOUDFLARE_API_KEY and CLOUDFLARE_EMAIL), which cannot be sent as a bearer token",
        }),
      ),
    ),
    Match.exhaustive,
  );
});

const resolveAccess = Effect.fnUntraced(function* () {
  const explicitToken = yield* ExplicitToken;

  if (Option.isNone(explicitToken)) {
    return yield* profileAccess();
  }

  const accountId = yield* Config.String("CLOUDFLARE_ACCOUNT_ID");

  return { accountId, token: explicitToken.value } satisfies R2Access;
});

const upload = Effect.fnUntraced(function* (media: ReadonlyArray<Media>) {
  const fs = yield* FileSystem.FileSystem;
  const client = yield* HttpClient.HttpClient;
  const bucket = yield* Config.String("DEMO_BUCKET");
  const { accountId, token } = yield* resolveAccess();

  const put = Effect.fnUntraced(function* (uploaded: ReadonlyArray<string>, item: Media) {
    const body = yield* fs.readFile(item.path).pipe(Effect.mapError(() => MediaUnreadable.make({ path: item.path })));

    const request = HttpClientRequest.put(
      `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${bucket}/objects/${item.key}`,
    ).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.setHeader("Cache-Control", CACHE_CONTROL),
      HttpClientRequest.bodyUint8Array(body, item.contentType),
    );

    const response = yield* client
      .execute(request)
      .pipe(Effect.mapError(() => UploadFailed.make({ key: item.key, uploaded })));

    if (response.status < 200 || response.status >= 300) {
      return yield* UploadFailed.make({ key: item.key, status: response.status, uploaded });
    }

    yield* Console.error(`uploaded ${item.key}`);

    return Array.append(uploaded, item.key);
  });

  return yield* Effect.reduce(media, Array.empty<string>, put);
});

/** Uploads each file to the Demos bucket under `pr-<pr>/<sha>/<name>` and returns one Markdown line per shown file. */
export const publish = Effect.fn("PrMedia.publish")(function* (options: PublishOptions) {
  const fs = yield* FileSystem.FileSystem;
  const baseUrl = yield* Config.URL("DEMO_BASE_URL");
  const described = yield* toMedia(options);
  const media = yield* refuseDuplicates(described);

  yield* Effect.forEach(
    media,
    (item) =>
      fs.access(item.path, { readable: true }).pipe(Effect.mapError(() => MediaUnreadable.make({ path: item.path }))),
    { concurrency: 1 },
  );

  if (options.dryRun) {
    yield* Effect.forEach(media, (item) => Console.error(`would upload ${item.key} (${item.contentType})`), {
      concurrency: 1,
    });
  } else {
    yield* upload(media);
  }

  return toMarkdown(baseUrl, media);
});
