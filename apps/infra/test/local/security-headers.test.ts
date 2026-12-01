import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import ApiWorker from "@pourover/backend";
import { compatibility } from "@pourover/backend/compatibility";
import { wwwAppSite } from "@pourover/www-app/binding";
import { wwwBackofficeSite } from "@pourover/www-backoffice/binding";

import { destroyUnlessKept } from "../Scenario.ts";
import StubAuthWorker from "./www-app/auth/worker.ts";
import { awaitAppReady } from "./www-app/awaitAppReady.ts";
import { builtWebsite } from "./www-app/builtWebsite.ts";
import StubOnboardingWorker from "./www-app/onboarding/worker.ts";
import { PROBE_HEADER } from "./www-app/probe/probeHeader.ts";

const providers = Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
  dev: true,
});

// Both apps forward to the same gateway here: the headers concern the answers their asset layer serves. The probe is
// the www-app's build and asset settings with a Worker that answers everything itself.
const Stack = Alchemy.Stack(
  "PouroverSecurityHeaders",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const path = yield* Path.Path;

    const api = yield* ApiWorker.pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test stack is a deployment entry point; it builds the real gateway against stub private Workers, as composeAuth builds it against the real ones.
      Effect.provide(StubOnboardingWorker.pipe(Layer.provideMerge(StubAuthWorker))),
    );

    const app = yield* builtWebsite("WwwAppBuilt", wwwAppSite, api, compatibility);
    const backoffice = yield* builtWebsite("WwwBackofficeBuilt", wwwBackofficeSite, api, compatibility);

    const probe = yield* builtWebsite(
      "WwwAppProbe",
      { ...wwwAppSite, main: path.join(import.meta.dirname, "www-app", "probe", "worker.ts") },
      api,
      compatibility,
    );

    return {
      app: app.url.as<string>(),
      backoffice: backoffice.url.as<string>(),
      probe: probe.url.as<string>(),
      gateway: api.url.as<string>(),
    };
  }),
);

const stack = beforeAll(deploy(Stack).pipe(Effect.tap(({ app }) => awaitAppReady(app))), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

const mediaType = (contentType: string | undefined) =>
  contentType === undefined ? undefined : String.split(contentType, ";")[0];

const answerAt = Effect.fn("answerAt")(function* (url: string) {
  const response = yield* HttpClient.get(url);
  const body = yield* response.text;

  return {
    body,
    seen: {
      status: response.status,
      type: mediaType(response.headers["content-type"]),
      policy: response.headers["content-security-policy"],
      sniffing: response.headers["x-content-type-options"],
      referrer: response.headers["referrer-policy"],
      worker: response.headers[PROBE_HEADER],
    },
  };
});

const entryScript = (html: string) =>
  Function.pipe(
    html,
    String.match(/<script type="module" crossorigin src="(\/assets\/[^"]+\.js)"/u),
    Option.flatMap((found) => Option.fromNullishOr(found[1])),
    Effect.fromOption,
  );

const servedSite = Effect.fn("servedSite")(function* (origin: string, deepLink: string) {
  const root = yield* answerAt(origin);
  const deep = yield* answerAt(`${origin}${deepLink}`);
  const script = yield* entryScript(root.body);
  const asset = yield* answerAt(`${origin}${script}`);
  const rules = yield* answerAt(`${origin}/_headers`);

  return {
    root: root.seen,
    deep: deep.seen,
    asset: asset.seen,
    rules: { ...rules.seen, isPage: rules.body === root.body },
  };
});

const pageAnswer = {
  status: 200,
  type: "text/html",
  policy: Array.join(
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ],
    "; ",
  ),
  sniffing: "nosniff",
  referrer: "strict-origin-when-cross-origin",
  worker: undefined,
};

// The asset layer keeps `_headers` out of the files it serves, so `/_headers` is a deep link like any other.
const servedAnswers = {
  root: pageAnswer,
  deep: pageAnswer,
  asset: { ...pageAnswer, type: "text/javascript" },
  rules: { ...pageAnswer, isPage: true },
};

test(
  "the built www-app answers its page, a deep link and its entry script with the security headers",
  Effect.gen(function* () {
    const { app } = yield* stack;
    const served = yield* servedSite(app, "/onboarding");

    expect(served).toStrictEqual(servedAnswers);
  }),
  { timeout: 60_000 },
);

test(
  "the built backoffice answers its page, a deep link and its entry script with the security headers",
  Effect.gen(function* () {
    const { backoffice } = yield* stack;
    const served = yield* servedSite(backoffice, "/employees");

    expect(served).toStrictEqual(servedAnswers);
  }),
  { timeout: 60_000 },
);

test(
  "serves the page, a deep link and the entry script from the asset layer, and only /api from the Worker",
  Effect.gen(function* () {
    const { probe } = yield* stack;
    const served = yield* servedSite(probe, "/onboarding");
    const api = yield* answerAt(`${probe}/api/health`);

    expect({ served, api: api.seen.worker }).toStrictEqual({ served: servedAnswers, api: "worker" });
  }),
  { timeout: 60_000 },
);

test(
  "hands GET /api/health on the built app's origin to the gateway and returns the gateway's own answer",
  Effect.gen(function* () {
    const { app, gateway } = yield* stack;
    const throughApp = yield* answerAt(`${app}/api/health`);
    const direct = yield* answerAt(`${gateway}/api/health`);

    expect({ throughApp, direct: direct.seen }).toStrictEqual({
      throughApp: {
        body: "ok",
        seen: {
          status: 200,
          type: "text/plain",
          policy: undefined,
          sniffing: undefined,
          referrer: undefined,
          worker: undefined,
        },
      },
      direct: throughApp.seen,
    });
  }),
  { timeout: 60_000 },
);
