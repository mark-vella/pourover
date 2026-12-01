import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";

export type Account = {
  readonly scripts: ReadonlyArray<string>;
  readonly hyperdrives: ReadonlyArray<{ readonly id: string; readonly name: string; readonly user: string }>;
  readonly namespaces: ReadonlyArray<{ readonly id: string; readonly title: string }>;
};

export type Fault = { readonly status: number; readonly body: string };

export const tokenCanary = "cf-token-canary-7f3a";

export const bodyCanary = "cf-body-canary-91c2";

export const unrelated: Account = {
  scripts: ["acme-website-prod", "alchemy-state-store"],
  hyperdrives: [{ id: "hd-globex", name: "globex-app", user: "globex" }],
  namespaces: [{ id: "kv-demos", title: "demos-cache" }],
};

const accountPath = "/client/v4/accounts/synthetic-account";

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

// The fake encodes only answers it writes itself, so a failed encode is a defect of the fake.
const json = (status: number, body: Schema.Json) =>
  encodeJson(body).pipe(
    Effect.orDie,
    Effect.map((text): Fault => ({ status, body: text })),
  );

const paged = (items: ReadonlyArray<Schema.Json>, url: URL, perPageCap: number, totalCount: boolean) => {
  const page = Number(url.searchParams.get("page") ?? "1");
  const perPage = Math.min(Number(url.searchParams.get("per_page") ?? "20"), perPageCap);
  const result = items.slice((page - 1) * perPage, page * perPage);
  const info = { page, per_page: perPage, count: result.length };

  const resultInfo = totalCount
    ? { ...info, total_count: items.length, total_pages: Math.ceil(items.length / perPage) }
    : info;

  return json(200, { success: true, result, result_info: resultInfo });
};

export type Behaviour = { readonly ignorePage: boolean };

const answer = (account: Account, url: URL, behaviour: Behaviour) => {
  const path = String.slice(accountPath.length)(url.pathname);
  const hyperdrive = /^\/hyperdrive\/configs\/(?<id>[^/]+)$/u.exec(path)?.groups?.["id"];
  const script = /^\/workers\/scripts\/(?<name>[^/]+)\/settings$/u.exec(path)?.groups?.["name"];

  const configs = Array.map(account.hyperdrives, ({ id, name, user }) => ({
    id,
    name,
    origin: { host: "db.example", port: 5432, user },
  }));

  if (behaviour.ignorePage && (path === "/hyperdrive/configs" || path === "/storage/kv/namespaces")) {
    const items = path === "/hyperdrive/configs" ? configs : account.namespaces;

    return json(200, { success: true, result: items.slice(0, 2) });
  }

  if (path === "/workers/scripts") {
    return json(200, { success: true, result: Array.map(account.scripts, (id) => ({ id })) });
  }

  if (path === "/hyperdrive/configs") {
    return paged(configs, url, 2, false);
  }

  if (path === "/storage/kv/namespaces") {
    return paged(account.namespaces, url, 2, true);
  }

  if (hyperdrive !== undefined) {
    return Option.match(
      Array.findFirst(account.hyperdrives, ({ id }) => id === hyperdrive),
      {
        onNone: () => json(404, { success: false, errors: [{ code: 2008 }] }),
        onSome: (found) =>
          json(200, {
            success: true,
            result: { id: found.id, name: found.name, origin: { host: "db.example", port: 5432, user: found.user } },
          }),
      },
    );
  }

  if (script !== undefined) {
    return account.scripts.includes(script)
      ? json(200, { success: true, result: {} })
      : json(404, { success: false, errors: [{ code: 10007 }] });
  }

  return json(404, { success: false, errors: [{ code: 7003 }] });
};

export const withSyntheticCloudflare =
  (
    account: Ref.Ref<Account>,
    faults: Ref.Ref<ReadonlyMap<string, Fault>>,
    behaviour: Behaviour = { ignorePage: false },
  ) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(
        Cloudflare.CloudflareEnvironment,
        Effect.succeed({
          type: "apiToken" as const,
          apiToken: Redacted.make(tokenCanary),
          accountId: "synthetic-account",
          source: { type: "env" as const },
        }),
      ),
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make((request, url) =>
          Effect.gen(function* () {
            const state = yield* Ref.get(account);
            const injected = yield* Ref.get(faults);
            const path = String.slice(accountPath.length)(url.pathname);
            const fault = injected.get(`${path}${url.search}`) ?? injected.get(path);
            const served = fault === undefined ? answer(state, url, behaviour) : Effect.succeed(fault);
            const { status, body } = yield* served;

            return HttpClientResponse.fromWeb(request, new Response(body, { status }));
          }),
        ),
      ),
    );
