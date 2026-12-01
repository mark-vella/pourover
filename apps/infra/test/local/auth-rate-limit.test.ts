import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Record from "effect/Record";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import ApiWorker from "@pourover/backend";
import { compatibility } from "@pourover/backend/compatibility";
import { WwwApp } from "@pourover/www-app/binding";

import { bindAuthRateLimit } from "../../src/AuthRateLimit.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import StubAuthWorker from "./www-app/auth/worker.ts";
import { awaitAppReady } from "./www-app/awaitAppReady.ts";
import { BROWSER_PASSWORD, browserEmail } from "./www-app/BrowserUsers.ts";
import StubOnboardingWorker from "./www-app/onboarding/worker.ts";

const providers = Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers());

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
  dev: true,
});

// The real gateway behind the real www-app Worker, with the limits every deployed stage binds (`composeAuth`).
const Stack = Alchemy.Stack(
  "PouroverAuthRateLimit",
  { providers, state: Alchemy.localState() },
  Effect.gen(function* () {
    const api = yield* ApiWorker.pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test stack is a deployment entry point; it builds the real gateway against stub private Workers, as composeAuth builds it against the real ones.
      Effect.provide(StubOnboardingWorker.pipe(Layer.provideMerge(StubAuthWorker))),
    );

    yield* bindAuthRateLimit(api, undefined);

    const app = yield* WwwApp(api, compatibility);

    return { app: app.url.as<string>() };
  }),
);

const stack = beforeAll(deploy(Stack).pipe(Effect.tap(({ app }) => awaitAppReady(app))), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

const manual = Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" });

/** One request from `address`, as Cloudflare's edge names the client in `CF-Connecting-IP`. */
const from = (address: string, request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request.pipe(HttpClientRequest.setHeader("cf-connecting-ip", address))).pipe(
    Effect.map((response) => ({ status: response.status, cookies: Record.keys(response.cookies.cookies) })),
    manual,
  );

const signIn = (app: string, name: string) =>
  HttpClientRequest.post(`${app}/api/auth/sign-in/email`).pipe(
    HttpClientRequest.bodyJsonUnsafe({ email: browserEmail(name), password: BROWSER_PASSWORD }),
  );

const signUp = (app: string, name: string) =>
  HttpClientRequest.post(`${app}/api/auth/sign-up/email`).pipe(
    HttpClientRequest.bodyJsonUnsafe({ name, email: browserEmail(name), password: BROWSER_PASSWORD }),
  );

const magicLink = (app: string, name: string) =>
  HttpClientRequest.post(`${app}/api/auth/sign-in/magic-link`).pipe(
    HttpClientRequest.bodyJsonUnsafe({ email: browserEmail(name), callbackURL: "/" }),
  );

test(
  "answers a client's 11th auth write in a minute with 429, an IPv6 client by its /64, a /48's 101st, and leaves other clients, reads and onboarding alone",
  Effect.gen(function* () {
    const { app } = yield* stack;
    const limited = "203.0.113.10";

    const admitted = yield* Effect.forEach(
      [
        signIn(app, "ada"),
        signIn(app, "ada"),
        signIn(app, "ada"),
        signIn(app, "ada"),
        signUp(app, "bea"),
        signUp(app, "bea"),
        signUp(app, "bea"),
        magicLink(app, "cy"),
        magicLink(app, "cy"),
        magicLink(app, "cy"),
      ],
      (request) => from(limited, request),
      { concurrency: 1 },
    );

    const eleventh = yield* HttpClient.execute(
      signIn(app, "ada").pipe(HttpClientRequest.setHeader("cf-connecting-ip", limited)),
    ).pipe(manual);

    const eleventhBody = yield* eleventh.text;

    const signInsFrom = (subnet: string, hosts: number) =>
      Effect.forEach(
        Array.range(1, hosts),
        (host) => Effect.map(from(`${subnet}::${host.toString(16)}`, signIn(app, "ada")), ({ status }) => status),
        { concurrency: 1 },
      );

    // One IPv6 client, a new address of its /64 for each write; then a neighbour on another /64 of the same /48.
    const oneSlash64 = yield* signInsFrom("2001:db8:1:2", 11);
    const neighbourSlash64 = yield* signInsFrom("2001:db8:1:3", 11);

    // One caller walking the /64s of its /48, ten writes from each, as far as the /48's 100.
    const walkedSlash64s = yield* Effect.forEach(
      Array.range(0, 9),
      (subnet) => signInsFrom(`2001:db8:2:${subnet}`, 10),
      { concurrency: 1 },
    );

    const eleventhSlash64 = yield* from("2001:db8:2:a::1", signIn(app, "ada"));
    const otherSlash48 = yield* from("2001:db8:3::1", signIn(app, "ada"));

    const otherAddress = yield* from("203.0.113.11", signIn(app, "ada"));
    const read = yield* from(limited, HttpClientRequest.get(`${app}/api/auth/get-session`));
    const onboarding = yield* from(limited, HttpClientRequest.post(`${app}/api/onboarding/client`));

    expect({
      admitted,
      eleventh: { status: eleventh.status, retryAfter: eleventh.headers["retry-after"], body: eleventhBody },
      oneSlash64,
      neighbourSlash64,
      walkedSlash64s: Array.dedupe(Array.flatten(walkedSlash64s)),
      eleventhSlash64: { status: eleventhSlash64.status },
      otherSlash48: otherSlash48.status,
      otherAddress,
      read: read.status,
      onboarding: onboarding.status,
    }).toStrictEqual({
      admitted: [
        { status: 200, cookies: ["session"] },
        { status: 200, cookies: ["session"] },
        { status: 200, cookies: ["session"] },
        { status: 200, cookies: ["session"] },
        {
          status: 302,
          cookies: ["__Secure-better-auth.session_token", "__Secure-better-auth.session_data"],
        },
        {
          status: 302,
          cookies: ["__Secure-better-auth.session_token", "__Secure-better-auth.session_data"],
        },
        {
          status: 302,
          cookies: ["__Secure-better-auth.session_token", "__Secure-better-auth.session_data"],
        },
        { status: 200, cookies: [] },
        { status: 200, cookies: [] },
        { status: 200, cookies: [] },
      ],
      eleventh: { status: 429, retryAfter: "60", body: '{"code":"TOO_MANY_REQUESTS"}' },
      oneSlash64: [200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 429],
      neighbourSlash64: [200, 200, 200, 200, 200, 200, 200, 200, 200, 200, 429],
      walkedSlash64s: [200],
      eleventhSlash64: { status: 429 },
      otherSlash48: 200,
      otherAddress: { status: 200, cookies: ["session"] },
      read: 200,
      onboarding: 200,
    });
  }),
  { timeout: 60_000 },
);
