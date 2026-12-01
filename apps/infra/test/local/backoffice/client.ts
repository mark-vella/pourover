import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Cookies from "effect/http/Cookies";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { type JWTHeaderParameters, type JWTPayload, SignJWT, type SignOptions, exportJWK, generateKeyPair } from "jose";

import ApiWorker from "@pourover/backend";
import {
  BACKOFFICE_ACCESS_AUDIENCE,
  BACKOFFICE_ACCESS_ISSUER,
  BACKOFFICE_OWNER_EMAIL,
  PUBLIC_BACKOFFICE_URL,
} from "@pourover/backend/access/BackofficeAccess";
import { AuthWorker } from "@pourover/backend/auth/binding";
import { BackofficeGateway } from "@pourover/backend/backoffice/binding";

import { cloudflareDomainProviders } from "../../../src/providers.ts";
import StubOnboardingWorker from "../www-app/onboarding/worker.ts";
import BackofficeAuthWorker from "./auth/worker.ts";
import BackofficeGatewayFixture from "./gateway/worker.ts";
import { AccessKeyFixture } from "./keys/binding.ts";
import AccessKeyFixtureWorker from "./keys/worker.ts";
import { AuthBindingProbe } from "./probe/binding.ts";
import AuthBindingProbeWorker from "./probe/worker.ts";
import { BackofficeWebsiteFixture } from "./website/binding.ts";
import BackofficeWebsiteFixtureWorker from "./website/worker.ts";

type PlainText = { readonly name: string; readonly text: string };

const issuer = "https://pourover-test.cloudflareaccess.com";

const audience = "4714c1358e65fe4b408ad6d432a5f878f08194bdb4752441fd56faefa9b2b6f2";

export const ownerEmail = "owner@example.test";

export const clientEmail = "client@example.test";

export const password = "correct horse battery staple";

export const configuredBackoffice: ReadonlyArray<PlainText> = [
  { name: BACKOFFICE_OWNER_EMAIL, text: ownerEmail },
  { name: BACKOFFICE_ACCESS_ISSUER, text: issuer },
  { name: BACKOFFICE_ACCESS_AUDIENCE, text: audience },
];

export type WebsiteUrl = "generated" | "invalid" | "non-web";

export const backofficeStack = (name: string, backoffice: ReadonlyArray<PlainText>, websiteUrl: WebsiteUrl) =>
  Alchemy.Stack(
    name,
    { providers: cloudflareDomainProviders, state: Alchemy.localState() },
    Effect.gen(function* () {
      const { api, auth, probe, keys, backofficeGateway, website } = yield* Effect.all(
        {
          api: ApiWorker,
          auth: AuthWorker,
          probe: AuthBindingProbe,
          keys: AccessKeyFixture,
          backofficeGateway: BackofficeGateway,
          website: BackofficeWebsiteFixture,
        },
        { concurrency: 1 },
      ).pipe(
        // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test stack is a deployment entry point; it builds both real gateways against the real auth implementation on an in-memory store.
        Effect.provide(
          Layer.mergeAll(StubOnboardingWorker, AuthBindingProbeWorker, BackofficeWebsiteFixtureWorker).pipe(
            Layer.provideMerge(BackofficeGatewayFixture),
            Layer.provideMerge(BackofficeAuthWorker),
            Layer.provideMerge(AccessKeyFixtureWorker),
          ),
        ),
      );

      yield* auth.bind`PUBLIC_APP_URL`({ env: { PUBLIC_APP_URL: api.url.as<string>() } });
      yield* auth.bind`PUBLIC_API_URL`({ env: { PUBLIC_API_URL: api.url.as<string>() } });

      const backofficeUrl = Match.value(websiteUrl).pipe(
        Match.when("generated", () => website.url.as<string>()),
        Match.when("non-web", () => "mailto:owner@example.test"),
        Match.when("invalid", () => "not a url"),
        Match.exhaustive,
      );

      const bindings = [
        ...Array.map(backoffice, (input) => ({ type: "plain_text" as const, name: input.name, text: input.text })),
        { type: "plain_text" as const, name: PUBLIC_BACKOFFICE_URL, text: backofficeUrl },
      ];

      yield* auth.bind`BACKOFFICE`({ bindings });
      yield* backofficeGateway.bind`BACKOFFICE`({ bindings });

      return {
        gateway: api.url.as<string>(),
        probe: probe.url.as<string>(),
        keys: keys.url.as<string>(),
        website: website.url.as<string>(),
        auth: auth.url.as<string>(),
        authCrons: auth.crons,
      };
    }),
  );

export type Signer = {
  readonly kid: string;
  readonly privateKey: CryptoKey;
  readonly jwk: object;
  readonly jwkJson: string;
};

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

export const makeSigner = Effect.fnUntraced(function* (kid: string) {
  const { publicKey, privateKey } = yield* Effect.promise(() => generateKeyPair("RS256", { extractable: true }));
  const exported = yield* Effect.promise(() => exportJWK(publicKey));
  const jwk = { ...exported, kid, alg: "RS256", use: "sig" };
  const jwkJson = yield* encodeJson(jwk).pipe(Effect.orDie);

  return { kid, privateKey, jwk, jwkJson } satisfies Signer;
});

export const assertionFor = Effect.fnUntraced(function* (
  signer: Signer,
  email: string,
  claims: JWTPayload = {},
  header: Partial<JWTHeaderParameters> = {},
  options: SignOptions = {},
) {
  const millis = yield* Clock.currentTimeMillis;
  const now = Math.floor(millis / 1000);

  return yield* Effect.promise(() =>
    new SignJWT({
      iss: issuer,
      aud: [audience],
      sub: `access-${email}`,
      email,
      type: "app",
      iat: now - 5,
      nbf: now - 5,
      exp: now + 600,
      ...claims,
    })
      .setProtectedHeader({ alg: "RS256", kid: signer.kid, typ: "JWT", ...header })
      .sign(signer.privateKey, options),
  );
});

export type Answer = {
  readonly status: number;
  readonly text: string;
  readonly cookie: string;
  readonly responseCookies: Cookies.Cookies;
  readonly location: string | undefined;
};

export const send = Effect.fnUntraced(
  function* (request: HttpClientRequest.HttpClientRequest) {
    const response = yield* HttpClient.execute(request);
    const text = yield* response.text;

    return {
      status: response.status,
      text,
      cookie: Cookies.toCookieHeader(response.cookies),
      responseCookies: response.cookies,
      location: response.headers["location"],
    } satisfies Answer;
  },
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
);

export const postJson = Effect.fnUntraced(function* (
  url: string,
  body: Schema.Json,
  headers: Record<string, string> = {},
) {
  const text = yield* encodeJson(body).pipe(Effect.orDie);

  return yield* send(
    HttpClientRequest.post(url).pipe(
      HttpClientRequest.setHeaders(headers),
      HttpClientRequest.setBody(HttpBody.text(text, "application/json")),
    ),
  );
});

export const setKeys = (keys: string, mode: Schema.Json) => postJson(`${keys}/__fixture`, mode);

export const keySet = (...signers: ReadonlyArray<Signer>) => ({
  mode: "keys",
  // The JSON text of `{ keys: [jwk, …] }`, joined from each signer's encoded key.
  body: `{"keys":[${Array.join(
    Array.map(signers, ({ jwkJson }) => jwkJson),
    ",",
  )}]}`,
});

const decodeCounts = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ fetches: Schema.Finite, aborted: Schema.Finite, cancelled: Schema.Finite })),
);

export const fixtureCounts = (keys: string) =>
  send(HttpClientRequest.get(`${keys}/__fixture`)).pipe(Effect.flatMap(({ text }) => decodeCounts(text)));

export const viaBinding = (
  probe: string,
  method: "GET" | "POST",
  target: string,
  headers: Record<string, string> = {},
) =>
  send(
    HttpClientRequest.make(method)(`${probe}/fetch`).pipe(
      HttpClientRequest.setHeaders({ ...headers, "x-auth-target": target }),
      method === "POST" ? HttpClientRequest.setBody(HttpBody.text("{}", "application/json")) : (request) => request,
    ),
  );

export const snapshot = (probe: string) => viaBinding(probe, "GET", "/__control").pipe(Effect.map(({ text }) => text));

export type ControlEdit = {
  readonly user?: { readonly role?: string; readonly emailVerified?: boolean; readonly banned?: boolean };
  readonly session?: { readonly impersonatedBy?: string | null; readonly expiresAt?: string };
};

export const editUser = Effect.fnUntraced(function* (probe: string, edit: ControlEdit & { readonly email: string }) {
  const text = yield* encodeJson(edit).pipe(Effect.orDie);

  return yield* send(
    HttpClientRequest.post(`${probe}/fetch`).pipe(
      HttpClientRequest.setHeaders({ "x-auth-target": "/__control" }),
      HttpClientRequest.setBody(HttpBody.text(text, "application/json")),
    ),
  );
});

export class FixtureNotReady extends Schema.TaggedError<FixtureNotReady, { readonly brand: unique symbol }>()(
  "FixtureNotReady",
  { status: Schema.Finite },
) {}

// workerd may still be starting a Worker when the stack reports done; its local registry answers 503 until it runs.
export const ready = <E, R>(request: Effect.Effect<Answer, E, R>) =>
  request.pipe(
    Effect.filterOrFail(
      ({ status }) => status !== 503 && status < 500,
      ({ status }) => FixtureNotReady.make({ status }),
    ),
    Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }),
  );

export class WorkerNotRegistered extends Schema.TaggedError<WorkerNotRegistered, { readonly brand: unique symbol }>()(
  "WorkerNotRegistered",
  { status: Schema.Finite, text: Schema.String },
) {}

const registryNotFound = /^Worker "[a-z0-9-]+" not found\. Make sure the worker is running locally\.$/u;

// A Worker reached only through another Worker's binding may still be starting; until then the local dev registry answers its own 503 (RegistryProxy.worker.ts:384).
export const registered = <E, R>(request: Effect.Effect<Answer, E, R>) =>
  request.pipe(
    Effect.filterOrFail(
      ({ status, text }) => status !== 503 || !registryNotFound.test(text),
      ({ status, text }) => WorkerNotRegistered.make({ status, text }),
    ),
    Effect.retry({
      while: (error) => Predicate.isTagged(error, "WorkerNotRegistered"),
      schedule: Schedule.spaced("1 second"),
      times: 29,
    }),
  );

let nextId = 0;

const nativeMessage = (
  tag: string,
  payload: Readonly<Record<string, Schema.Json>>,
  headers: ReadonlyArray<readonly [string, string]>,
) => {
  nextId += 1;

  return {
    // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- this message is built by hand on purpose: a binding holder needs no typed client to send it.
    _tag: "Request",
    id: `${nextId}`,
    tag,
    payload,
    headers: Array.map(headers, ([name, value]) => [name, value]),
  };
};

const failureOf = (text: string) => {
  const failure = /"_tag":"((?:Backoffice|SessionLookup|Employee)\w+)"/u.exec(text)?.[1];

  if (failure === "EmployeeAlreadyExists") {
    return `${failure} ${/"userId":"([^"]+)"/u.exec(text)?.[1] ?? ""}`;
  }

  return failure;
};

export const nativeAnswer = (
  probe: string,
  tag: string,
  payload: Readonly<Record<string, Schema.Json>>,
  headers: ReadonlyArray<readonly [string, string]> = [],
) =>
  postJson(`${probe}/native`, nativeMessage(tag, payload, headers)).pipe(
    Effect.map(({ text }) => {
      if (String.includes('"_tag":"Success","value":null')(text)) {
        return { outcome: "Success null", text };
      }

      if (String.includes('"_tag":"Success"')(text)) {
        return { outcome: String.trim(`Success ${/"email":"([^"]+)"/u.exec(text)?.[1] ?? ""}`), text };
      }

      return { outcome: failureOf(text) ?? `Other ${String.slice(0, 200)(text)}`, text };
    }),
  );

export const nativeLostAnswer = (probe: string, tag: string, payload: Readonly<Record<string, Schema.Json>>) =>
  postJson(`${probe}/native-lost`, nativeMessage(tag, payload, [])).pipe(
    Effect.map(({ status, text }) => ({ status, text })),
  );

export const nativeCall = (
  probe: string,
  tag: string,
  payload: Readonly<Record<string, Schema.Json>>,
  headers: ReadonlyArray<readonly [string, string]> = [],
) => nativeAnswer(probe, tag, payload, headers).pipe(Effect.map(({ outcome }) => outcome));

export const identity = (probe: string, accessAssertion: string, cookie: string) =>
  nativeCall(probe, "GetBackofficeIdentity", { accessAssertion, cookie });

export const signUpAndIn = Effect.fnUntraced(function* (gateway: string, probe: string, email: string, role: string) {
  const origin = { origin: gateway };

  yield* postJson(`${gateway}/api/auth/sign-up/email`, { email, password, name: email }, origin).pipe(
    Effect.retry({
      while: (error) => Predicate.isTagged(error, "HttpClientError"),
      schedule: Schedule.spaced("1 second"),
      times: 20,
    }),
  );
  yield* editUser(probe, { email, user: { role, emailVerified: true } });

  const signedIn = yield* postJson(`${gateway}/api/auth/sign-in/email`, { email, password }, origin);

  return signedIn.cookie;
});

const decodeKeyRequests = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({ started: Schema.Finite, signalsAborted: Schema.Finite, bodiesCancelled: Schema.Finite }),
  ),
);

const decodeGatewayKeyRequests = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ started: Schema.Finite, pending: Schema.Finite })),
);

export const gatewayKeyRequests = (website: string) =>
  send(HttpClientRequest.get(`${website}/__fixture/keys`)).pipe(
    Effect.flatMap(({ text }) => decodeGatewayKeyRequests(text)),
  );

export const keyRequests = (probe: string) =>
  viaBinding(probe, "GET", "/__control/keys").pipe(Effect.flatMap(({ text }) => decodeKeyRequests(text)));

const decodeMail = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.Struct({ kind: Schema.String, to: Schema.String, url: Schema.String }))),
);

export const setSessionOutage = Effect.fnUntraced(function* (probe: string, sessionReads: boolean) {
  const text = yield* encodeJson({ sessionReads }).pipe(Effect.orDie);

  return yield* send(
    HttpClientRequest.post(`${probe}/fetch`).pipe(
      HttpClientRequest.setHeaders({ "x-auth-target": "/__control/outage" }),
      HttpClientRequest.setBody(HttpBody.text(text, "application/json")),
    ),
  );
});

export const sentMail = (probe: string) =>
  viaBinding(probe, "GET", "/__control/mail").pipe(Effect.flatMap(({ text }) => decodeMail(text)));

const decodeLookups = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Finite)));

export const emailLookups = (probe: string, email: string) =>
  viaBinding(probe, "GET", "/__control/lookups").pipe(
    Effect.flatMap(({ text }) => decodeLookups(text)),
    Effect.map((counts) => counts[email] ?? 0),
  );

const StoredUser = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  name: Schema.String,
  role: Schema.String.pipe(Schema.NullOr, Schema.optional),
  emailVerified: Schema.Boolean,
  banned: Schema.NullOr(Schema.Boolean),
  status: Schema.optional(Schema.String),
});

const decodeStore = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      users: Schema.Array(StoredUser),
      accounts: Schema.Array(Schema.Struct({ userId: Schema.String, providerId: Schema.String })),
      sessions: Schema.Array(Schema.Struct({ userId: Schema.String })),
    }),
  ),
);

export const storedAccounts = (probe: string, email: string) =>
  snapshot(probe).pipe(
    Effect.flatMap(decodeStore),
    Effect.map(({ users, accounts, sessions }) =>
      Function.pipe(
        users,
        Array.filter((row) => row.email === email),
        Array.map((row) => ({
          ...row,
          accountRows: Array.filter(accounts, ({ userId }) => userId === row.id).length,
          sessionRows: Array.filter(sessions, ({ userId }) => userId === row.id).length,
        })),
      ),
    ),
  );

export const durableObjectFiles = Effect.fnUntraced(function* (namespaceDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = path.resolve(".alchemy", "local", namespaceDir);
  const exists = yield* fs.exists(dir);

  if (!exists) {
    return [];
  }

  const files = yield* fs.readDirectory(dir);

  return Array.filter(files, (file) => !String.startsWith("metadata.sqlite")(file));
});
