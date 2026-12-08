import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Cookies from "effect/http/Cookies";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Test from "@alchemy.run/test/Vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect } from "@effect/vitest";

import { cloudflareDomainProviders } from "../../src/providers.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import {
  assertionFor,
  editUser,
  makeSigner,
  ownerEmail,
  password,
  postJson,
  ready,
  send,
  sentMail,
  setKeys,
  storedAccounts,
  viaBinding,
} from "./backoffice/client.ts";
import { websiteStack } from "./backoffice/websiteStack.ts";
import { resolvedWorkers } from "./resolvedWorkers.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: cloudflareDomainProviders,
  state: Alchemy.localState(),
  dev: true,
});

const Stack = websiteStack("PouroverBackofficeWebsite", "website");

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

const get = (url: string, headers: Record<string, string>) =>
  send(HttpClientRequest.get(url).pipe(HttpClientRequest.setHeaders(headers)));

const post = (url: string, headers: Record<string, string>, body: string) =>
  send(
    HttpClientRequest.post(url).pipe(
      HttpClientRequest.setHeaders(headers),
      HttpClientRequest.setBody(HttpBody.text(body, "application/json")),
    ),
  );

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

test(
  "the real Website serves its app and forwards login, identity, creation and sign-out to the private gateway",
  Effect.gen(function* () {
    const { gateway, probe, keys, website, edge: edgeUrl, edgePublicJwk } = yield* stack;
    const k1 = yield* makeSigner("k1");

    yield* HttpClientRequest.get(`${keys}/__fixture`).pipe(send, ready);
    yield* ready(viaBinding(probe, "GET", "/__control"));
    yield* HttpClientRequest.get(`${gateway}/api/auth/get-session`).pipe(send, ready);
    yield* HttpClientRequest.get(`${website}/api/backoffice/me`).pipe(send, ready);

    const edgeKey = yield* decodeJson(edgePublicJwk);
    const keysBody = yield* encodeJson({ keys: [k1.jwk, edgeKey] });

    yield* setKeys(keys, { mode: "keys", body: keysBody });

    yield* postJson(
      `${gateway}/api/auth/sign-up/email`,
      { email: ownerEmail, password, name: "Owner" },
      { origin: gateway },
    ).pipe(
      Effect.retry({
        while: (error) => Predicate.isTagged(error, "HttpClientError"),
        schedule: Schedule.spaced("1 second"),
        times: 20,
      }),
    );
    yield* editUser(probe, { email: ownerEmail, user: { role: "superadmin", emailVerified: true } });

    const assertion = yield* assertionFor(k1, ownerEmail);
    const edge = { "cf-access-jwt-assertion": assertion };
    const fromWebsite = { ...edge, origin: website };

    const shell = yield* get(`${website}/`, {});
    const deepLink = yield* get(`${website}/anything/deep`, {});

    const linkBody = yield* encodeJson({ email: ownerEmail, callbackURL: `${website}/` });
    const linkRequest = yield* post(`${website}/api/auth/sign-in/magic-link`, fromWebsite, linkBody);

    const mail = yield* sentMail(probe);

    const link = Array.findLast(mail, ({ kind, to }) => kind === "magic-link" && to === ownerEmail).pipe(
      Option.match({ onNone: () => "", onSome: ({ url }) => url }),
    );

    const linkUrl = new URL(link);

    const callbackWithoutAccess = yield* get(link, {});
    const callback = yield* get(link, edge);
    const cookie = callback.cookie;

    const me = yield* get(`${website}/api/backoffice/me`, { ...edge, cookie });

    const meThroughEdge = yield* get(`${edgeUrl}/api/backoffice/me`, { cookie });

    const create = (email: string) =>
      encodeJson({ name: "Ada Lovelace", email }).pipe(
        Effect.flatMap((body) => post(`${website}/api/backoffice/employees`, { ...fromWebsite, cookie }, body)),
      );

    const created = yield* create(" Ada@Example.test ");
    const duplicate = yield* create("ada@example.test");
    const stored = yield* storedAccounts(probe, "ada@example.test");

    const signOut = yield* post(`${website}/api/auth/sign-out`, { ...fromWebsite, cookie }, "{}");
    const meAfterSignOut = yield* get(`${website}/api/backoffice/me`, { ...edge, cookie });
    const createAfterSignOut = yield* create("grace@example.test");

    const [resolvedWebsite, resolvedGateway] = yield* resolvedWorkers("PouroverBackofficeWebsite", [
      "WwwBackoffice",
      "BackofficeGateway",
    ]).pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- this test is the entry point that reads the stack's local state; it provides Node's file system there.
      Effect.provide(NodeServices.layer),
    );

    const gatewayServices =
      resolvedGateway === undefined
        ? undefined
        : Array.filter(resolvedGateway.services, (name) => name !== "AccessKeyFixture");

    expect({
      shell: [shell.status, String.includes('<div id="root"></div>')(shell.text)],
      deepLink: [deepLink.status, String.includes('<div id="root"></div>')(deepLink.text)],
      linkRequest: linkRequest.status,
      linkHost: linkUrl.origin,
      linkCallback: linkUrl.searchParams.get("callbackURL"),
      callbackWithoutAccess: callbackWithoutAccess.status,
      callback: callback.status,
      callbackLocation: callback.location,
      sessionCookieHostOnly: Option.exists(
        Cookies.get(callback.responseCookies, "better-auth.session_token"),
        ({ options }) => options?.domain === undefined,
      ),
      me: [me.status, String.includes(`"email":"${ownerEmail}"`)(me.text)],
      meThroughEdge: [meThroughEdge.status, String.includes(`"email":"${ownerEmail}"`)(meThroughEdge.text)],
      created: created.status,
      createdBody: String.replace(/"userId":"[^"]+"/u, '"userId":"<id>"')(created.text),
      duplicate: duplicate.status,
      duplicateNamesCreatedId:
        stored.length === 1 && String.includes(`"userId":"${stored[0]?.id ?? "?"}"`)(duplicate.text),
      stored: Array.map(stored, ({ role, emailVerified, status, accountRows, sessionRows }) => ({
        role,
        emailVerified,
        status,
        accountRows,
        sessionRows,
      })),
      signOut: signOut.status,
      meAfterSignOut: meAfterSignOut.text,
      createAfterSignOut: createAfterSignOut.text,
      websiteServices: resolvedWebsite?.services,
      websiteObservability: resolvedWebsite?.observability,
      websiteWorkersDev: resolvedWebsite?.workersDev,
      gatewayServices,
      gatewayWorkersDev: resolvedGateway?.workersDev,
    }).toStrictEqual({
      shell: [200, true],
      deepLink: [200, true],
      linkRequest: 200,
      linkHost: new URL(website).origin,
      linkCallback: `${website}/`,
      callbackWithoutAccess: 401,
      callback: 302,
      callbackLocation: `${website}/`,
      sessionCookieHostOnly: true,
      me: [200, true],
      meThroughEdge: [200, true],
      created: 201,
      createdBody:
        '{"userId":"<id>","name":"Ada Lovelace","email":"ada@example.test","role":"client","emailVerified":false,"status":"created"}',
      duplicate: 409,
      duplicateNamesCreatedId: true,
      stored: [{ role: "client", emailVerified: false, status: "created", accountRows: 0, sessionRows: 0 }],
      signOut: 200,
      meAfterSignOut: '{"_tag":"BackofficeUnauthorized"}',
      createAfterSignOut: '{"_tag":"BackofficeUnauthorized"}',
      websiteServices: ["GATEWAY"],
      websiteObservability: {
        enabled: true,
        logs: { enabled: true, invocationLogs: true },
        redactQueryString: true,
      },
      websiteWorkersDev: { enabled: true, previewsEnabled: false },
      gatewayServices: ["Auth"],
      gatewayWorkersDev: false,
    });
  }),
  { timeout: 120_000 },
);
