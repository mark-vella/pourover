import * as Auth from "alchemy/Auth";
import * as Array from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as TestConsole from "effect/testing/TestConsole";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer.make takes Node's createServer as its server factory, and every NodeHttpServer layer is built on it.
import { createServer } from "node:http";

import * as CloudflareEnvironment from "@alchemy.run/cloudflare/CloudflareEnvironment";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import {
  CloudflareCredentialsUnavailable,
  CommitSha,
  MediaRefused,
  MediaUnreadable,
  PrNumber,
  UploadFailed,
  UploadHttpClient,
  publish,
} from "../src/PrMedia.ts";

const credentials = {
  CLOUDFLARE_ACCOUNT_ID: "acc123",
  CLOUDFLARE_API_TOKEN: "secret-token",
  DEMO_BUCKET: "pourover-demos",
  DEMO_BASE_URL: "https://pub-demo.r2.dev",
};

const demo = {
  DEMO_BUCKET: "pourover-demos",
  DEMO_BASE_URL: "https://pub-demo.r2.dev",
};

type Profile = CloudflareEnvironment.CloudflareEnvironment["Service"];

const oauthProfile: Profile = Effect.succeed({
  type: "oauth",
  accessToken: Redacted.make("profile-oauth-token"),
  expires: 0,
  accountId: "0123456789abcdef0123456789abcdef",
  source: { type: "oauth" },
});

const unreadProfile: Profile = Effect.die("the profile was read");

const pr = PrNumber.make(37);

const sha = CommitSha.make("abc1234");

type Sent = {
  readonly method: string;
  readonly url: string;
  readonly contentType: string | undefined;
  readonly cacheControl: string | undefined;
  readonly authorization: string | undefined;
  readonly body: string;
};

const recordingClient = Effect.fnUntraced(function* (statusOf: (attempt: number) => number = () => 200) {
  const sent = yield* Ref.make<ReadonlyArray<Sent>>([]);

  const client = HttpClient.make((request, url) =>
    Effect.gen(function* () {
      const body = Match.value(request.body).pipe(
        Match.tag("Uint8Array", (bytes) => new TextDecoder().decode(bytes.body)),
        Match.orElse(() => ""),
      );

      const before = yield* Ref.getAndUpdate(sent, (previous) => [
        ...previous,
        {
          method: request.method,
          url: url.href,
          contentType: request.headers["content-type"],
          cacheControl: request.headers["cache-control"],
          authorization: request.headers["authorization"],
          body,
        },
      ]);

      return HttpClientResponse.fromWeb(request, new Response(null, { status: statusOf(before.length + 1) }));
    }),
  );

  return { client, sent: Ref.get(sent) };
});

const writeMedia = Effect.fnUntraced(function* (files: ReadonlyArray<string>, absent: ReadonlyArray<string>) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();

  return yield* Effect.forEach(
    files,
    (file) =>
      Effect.gen(function* () {
        const target = path.join(root, file);

        if (absent.includes(file)) {
          return target;
        }

        yield* fs.makeDirectory(path.dirname(target), { recursive: true });
        yield* fs.writeFileString(target, `bytes of ${file}`);

        return target;
      }),
    { concurrency: 1 },
  );
});

const run = Effect.fnUntraced(function* (options: {
  readonly files: ReadonlyArray<string>;
  readonly absent?: ReadonlyArray<string>;
  readonly dryRun?: boolean;
  readonly env?: Record<string, string>;
  readonly profile?: Profile;
  readonly statusOf?: (attempt: number) => number;
}) {
  const { client, sent } = yield* recordingClient(options.statusOf);
  const paths = yield* writeMedia(options.files, options.absent ?? []);

  const result = yield* publish({ pr, sha, files: paths, dryRun: options.dryRun ?? false }).pipe(
    Effect.result,
    Effect.provideService(HttpClient.HttpClient, client),
    Effect.provideService(CloudflareEnvironment.CloudflareEnvironment, options.profile ?? unreadProfile),
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(options.env ?? credentials)),
  );

  const requests = yield* sent;

  return { result, requests, paths };
}, Effect.scoped);

describe("publish", () => {
  it.layer(NodeServices.layer)((withFiles) => {
    withFiles.effect(
      "PUTs each file to its pr-<number>/<commit>/<name> key with its type, cache policy and token",
      () =>
        Effect.gen(function* () {
          const { result, requests } = yield* run({ files: ["shots/390-profile.png", "clip.webm"] });

          expect(result).toEqual(
            Result.succeed([
              "![390-profile.png](https://pub-demo.r2.dev/pr-37/abc1234/390-profile.png)",
              "[clip.webm](https://pub-demo.r2.dev/pr-37/abc1234/clip.webm)",
            ]),
          );
          expect(requests).toEqual([
            {
              method: "PUT",
              url: "https://api.cloudflare.com/client/v4/accounts/acc123/r2/buckets/pourover-demos/objects/pr-37/abc1234/390-profile.png",
              contentType: "image/png",
              cacheControl: "public, max-age=31536000, immutable",
              authorization: "Bearer secret-token",
              body: "bytes of shots/390-profile.png",
            },
            {
              method: "PUT",
              url: "https://api.cloudflare.com/client/v4/accounts/acc123/r2/buckets/pourover-demos/objects/pr-37/abc1234/clip.webm",
              contentType: "video/webm",
              cacheControl: "public, max-age=31536000, immutable",
              authorization: "Bearer secret-token",
              body: "bytes of clip.webm",
            },
          ]);
        }),
    );

    withFiles.effect("uses CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID over the Alchemy profile", () =>
      Effect.gen(function* () {
        const { result, requests } = yield* run({ files: ["shot.png"], profile: oauthProfile });

        expect(result).toEqual(Result.succeed(["![shot.png](https://pub-demo.r2.dev/pr-37/abc1234/shot.png)"]));
        expect(Array.map(requests, ({ url, authorization }) => ({ url, authorization }))).toEqual([
          {
            url: "https://api.cloudflare.com/client/v4/accounts/acc123/r2/buckets/pourover-demos/objects/pr-37/abc1234/shot.png",
            authorization: "Bearer secret-token",
          },
        ]);
      }),
    );

    withFiles.effect("without CLOUDFLARE_API_TOKEN, sends the profile's OAuth token to the profile's account", () =>
      Effect.gen(function* () {
        const { result, requests } = yield* run({ files: ["shot.png"], env: demo, profile: oauthProfile });

        expect(result).toEqual(Result.succeed(["![shot.png](https://pub-demo.r2.dev/pr-37/abc1234/shot.png)"]));
        expect(Array.map(requests, ({ url, authorization }) => ({ url, authorization }))).toEqual([
          {
            url: "https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/r2/buckets/pourover-demos/objects/pr-37/abc1234/shot.png",
            authorization: "Bearer profile-oauth-token",
          },
        ]);
      }),
    );

    withFiles.effect("treats an empty CLOUDFLARE_API_TOKEN as unset and keeps a set CLOUDFLARE_ACCOUNT_ID", () =>
      Effect.gen(function* () {
        const { requests } = yield* run({
          files: ["shot.png"],
          env: { ...demo, CLOUDFLARE_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "acc123" },
          profile: oauthProfile,
        });

        expect(Array.map(requests, ({ url, authorization }) => ({ url, authorization }))).toEqual([
          {
            url: "https://api.cloudflare.com/client/v4/accounts/acc123/r2/buckets/pourover-demos/objects/pr-37/abc1234/shot.png",
            authorization: "Bearer profile-oauth-token",
          },
        ]);
      }),
    );

    withFiles.effect(
      "fails with CloudflareCredentialsUnavailable, naming both options, when neither source has one",
      () =>
        Effect.gen(function* () {
          const { result, requests } = yield* run({
            files: ["shot.png"],
            env: demo,
            profile: Effect.die(
              Auth.CredentialsUnavailable.make({
                provider: "Cloudflare",
                message: "Provider 'Cloudflare' is not configured in profile 'default'.",
              }),
            ),
          });

          const failure = CloudflareCredentialsUnavailable.make({
            detail: "Provider 'Cloudflare' is not configured in profile 'default'.",
          });

          expect(result).toEqual(Result.fail(failure));
          expect(failure.message).toBe(
            "Cloudflare credentials unavailable (Provider 'Cloudflare' is not configured in profile 'default'.). Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, or sign in to Cloudflare in an Alchemy profile outside CI.",
          );
          expect(requests).toEqual([]);
        }),
    );

    withFiles.effect("refuses a profile that holds a global API key before sending anything", () =>
      Effect.gen(function* () {
        const { result, requests } = yield* run({
          files: ["shot.png"],
          env: demo,
          profile: Effect.succeed({
            type: "apiKey",
            apiKey: Redacted.make("global-key"),
            email: Redacted.make("owner@example.com"),
            accountId: "0123456789abcdef0123456789abcdef",
            source: { type: "stored" },
          }),
        });

        expect(result).toEqual(
          Result.fail(
            CloudflareCredentialsUnavailable.make({
              detail:
                "the resolved credentials are a global API key (from the profile or from CLOUDFLARE_API_KEY and CLOUDFLARE_EMAIL), which cannot be sent as a bearer token",
            }),
          ),
        );
        expect(requests).toEqual([]);
      }),
    );

    withFiles.effect("shows a video with its same-stem GIF as a linked preview, and the GIF only there", () =>
      Effect.gen(function* () {
        const { result } = yield* run({ files: ["demo.gif", "shot.jpeg", "demo.mp4", "other.gif"] });

        expect(result).toEqual(
          Result.succeed([
            "![shot.jpeg](https://pub-demo.r2.dev/pr-37/abc1234/shot.jpeg)",
            "[![demo.mp4](https://pub-demo.r2.dev/pr-37/abc1234/demo.gif)](https://pub-demo.r2.dev/pr-37/abc1234/demo.mp4)",
            "![other.gif](https://pub-demo.r2.dev/pr-37/abc1234/other.gif)",
          ]),
        );
      }),
    );

    withFiles.effect("refuses a type outside the allowed list, SVG included, before sending anything", () =>
      Effect.gen(function* () {
        const { result, requests, paths } = yield* run({ files: ["first.png", "diagram.svg"] });

        expect(result).toEqual(Result.fail(MediaRefused.make({ path: paths[1] ?? "", reason: "unsupported-type" })));
        expect(requests).toEqual([]);
      }),
    );

    withFiles.effect("refuses a name outside letters, digits, dot, dash and underscore before sending anything", () =>
      Effect.gen(function* () {
        const { result, requests, paths } = yield* run({ files: ["first.png", "my shot.png"] });

        expect(result).toEqual(Result.fail(MediaRefused.make({ path: paths[1] ?? "", reason: "unsafe-name" })));
        expect(requests).toEqual([]);
      }),
    );

    withFiles.effect("refuses two files with one name before sending anything", () =>
      Effect.gen(function* () {
        const { result, requests, paths } = yield* run({ files: ["a/shot.png", "b/shot.png"] });

        expect(result).toEqual(Result.fail(MediaRefused.make({ path: paths[1] ?? "", reason: "duplicate-name" })));
        expect(requests).toEqual([]);
      }),
    );

    withFiles.effect("refuses a file it cannot read before sending anything", () =>
      Effect.gen(function* () {
        const { result, requests, paths } = yield* run({
          files: ["first.png", "missing.png"],
          absent: ["missing.png"],
        });

        expect(result).toEqual(Result.fail(MediaUnreadable.make({ path: paths[1] ?? "" })));
        expect(requests).toEqual([]);
      }),
    );

    withFiles.effect("stops at the first non-2xx answer and names the keys already uploaded", () =>
      Effect.gen(function* () {
        const { result, requests } = yield* run({
          files: ["one.png", "two.png", "three.png"],
          statusOf: (attempt) => (attempt === 2 ? 403 : 200),
        });

        expect(result).toEqual(
          Result.fail(
            UploadFailed.make({ key: "pr-37/abc1234/two.png", status: 403, uploaded: ["pr-37/abc1234/one.png"] }),
          ),
        );
        expect(Array.map(requests, ({ url }) => url)).toEqual([
          "https://api.cloudflare.com/client/v4/accounts/acc123/r2/buckets/pourover-demos/objects/pr-37/abc1234/one.png",
          "https://api.cloudflare.com/client/v4/accounts/acc123/r2/buckets/pourover-demos/objects/pr-37/abc1234/two.png",
        ]);
      }),
    );

    withFiles.effect("on a dry run needs only DEMO_BASE_URL, sends nothing and returns the Markdown", () =>
      Effect.gen(function* () {
        const { result, requests } = yield* run({
          files: ["390-profile.png"],
          dryRun: true,
          env: { DEMO_BASE_URL: "https://pub-demo.r2.dev/" },
        });

        expect(result).toEqual(
          Result.succeed(["![390-profile.png](https://pub-demo.r2.dev/pr-37/abc1234/390-profile.png)"]),
        );
        expect(requests).toEqual([]);
      }),
    );
  });
});

describe("publish with a recording console", () => {
  it.layer(Layer.mergeAll(NodeServices.layer, TestConsole.layer))((withConsole) => {
    withConsole.effect("keeps the profile's token out of the result and the console, on success and on failure", () =>
      Effect.gen(function* () {
        const succeeded = yield* run({ files: ["one.png"], env: demo, profile: oauthProfile });
        const failed = yield* run({ files: ["two.png"], env: demo, profile: oauthProfile, statusOf: () => 403 });
        const logLines = yield* TestConsole.logLines;
        const errorLines = yield* TestConsole.errorLines;

        expect(errorLines).toEqual(["uploaded pr-37/abc1234/one.png"]);
        expect(logLines).toEqual([]);
        expect(failed.result).toEqual(
          Result.fail(UploadFailed.make({ key: "pr-37/abc1234/two.png", status: 403, uploaded: [] })),
        );

        const rendered = yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))([
          succeeded.result,
          failed.result,
          globalThis.String(failed.result),
        ]);

        expect(rendered).not.toContain("profile-oauth-token");
      }),
    );
  });
});

const redirectingR2 = Effect.fnUntraced(function* (status: 302 | 307) {
  const received = yield* Ref.make<ReadonlyArray<string>>([]);
  const server = yield* NodeHttpServer.make(createServer, { port: 0, host: "127.0.0.1" });

  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;

      yield* Ref.update(received, (previous) => [...previous, `${request.method} ${request.url}`]);

      return String.endsWith("/two.png")(request.url)
        ? HttpServerResponse.redirect("/accepted", { status })
        : HttpServerResponse.empty({ status: 200 });
    }),
  );

  const client = yield* HttpClient.HttpClient;
  const origin = HttpServer.formatAddress(server.address);

  const loopback = HttpClient.mapRequest(
    client,
    HttpClientRequest.updateUrl((url) => String.replace("https://api.cloudflare.com", origin)(url)),
  );

  return { client: loopback, received: Ref.get(received) };
});

describe("publish over the CLI's transport", () => {
  it.layer(Layer.mergeAll(NodeServices.layer, UploadHttpClient))((withTransport) => {
    for (const status of [302, 307] as const) {
      withTransport.effect(`fails on a ${status} with its status and follows no redirect`, () =>
        Effect.gen(function* () {
          const { client, received } = yield* redirectingR2(status);
          const paths = yield* writeMedia(["one.png", "two.png", "three.png"], []);

          const result = yield* publish({ pr, sha, files: paths, dryRun: false }).pipe(
            Effect.result,
            Effect.provideService(HttpClient.HttpClient, client),
            Effect.provideService(CloudflareEnvironment.CloudflareEnvironment, unreadProfile),
            Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(credentials)),
          );

          const requests = yield* received;

          expect(result).toEqual(
            Result.fail(
              UploadFailed.make({ key: "pr-37/abc1234/two.png", status, uploaded: ["pr-37/abc1234/one.png"] }),
            ),
          );
          expect(requests).toEqual([
            "PUT /client/v4/accounts/acc123/r2/buckets/pourover-demos/objects/pr-37/abc1234/one.png",
            "PUT /client/v4/accounts/acc123/r2/buckets/pourover-demos/objects/pr-37/abc1234/two.png",
          ]);
        }).pipe(Effect.scoped),
      );
    }
  });
});
