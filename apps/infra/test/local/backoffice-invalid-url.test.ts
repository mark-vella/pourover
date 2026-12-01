import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Record from "effect/Record";
import * as String from "effect/String";

import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import { cloudflareDomainProviders } from "../../src/providers.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import {
  assertionFor,
  backofficeStack,
  configuredBackoffice,
  emailLookups,
  keyRequests,
  keySet,
  makeSigner,
  nativeCall,
  ownerEmail,
  password,
  postJson,
  ready,
  send,
  setKeys,
  signUpAndIn,
  storedAccounts,
} from "./backoffice/client.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: cloudflareDomainProviders,
  state: Alchemy.localState(),
  dev: true,
});

const Stack = backofficeStack("PouroverBackofficeInvalidWebsite", configuredBackoffice, "non-web");

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

test(
  "a non-web website URL disables the gateway while valid Access settings and ordinary auth remain usable",
  Effect.gen(function* () {
    const { gateway, probe, keys, website } = yield* stack;

    yield* HttpClientRequest.get(`${keys}/__fixture`).pipe(send, ready);
    yield* HttpClientRequest.get(`${gateway}/api/auth/get-session`).pipe(send, ready);
    yield* HttpClientRequest.get(`${website}/__fixture/keys`).pipe(send, ready);

    const signer = yield* makeSigner("valid-owner");
    yield* setKeys(keys, keySet(signer));
    const cookie = yield* signUpAndIn(gateway, probe, ownerEmail, "superadmin");
    const assertion = yield* assertionFor(signer, ownerEmail);
    const credentials = { cookie, "cf-access-jwt-assertion": assertion };
    const headers = { ...credentials, origin: website };
    const before = yield* keyRequests(probe);

    const results = yield* Effect.all(
      {
        me: send(HttpClientRequest.get(`${website}/api/backoffice/me`).pipe(HttpClientRequest.setHeaders(credentials))),
        create: postJson(
          `${website}/api/backoffice/employees`,
          { name: "No account", email: "not-created@example.test" },
          headers,
        ),
        login: postJson(`${website}/api/auth/sign-in/email`, { email: ownerEmail, password }, headers),
      },
      { concurrency: 1 },
    ).pipe(Effect.map(Record.map(({ status, text }) => `${status} ${text}`)));

    const after = yield* keyRequests(probe);
    const rows = yield* storedAccounts(probe, "not-created@example.test");
    const lookups = yield* emailLookups(probe, "not-created@example.test");
    const actor = yield* nativeCall(probe, "GetActor", { cookie });

    const session = yield* send(
      HttpClientRequest.get(`${gateway}/api/auth/get-session`).pipe(HttpClientRequest.setHeader("cookie", cookie)),
    );

    const signedOut = yield* postJson(`${gateway}/api/auth/sign-out`, {}, { cookie, origin: gateway });

    const replayed = yield* send(
      HttpClientRequest.get(`${gateway}/api/auth/get-session`).pipe(HttpClientRequest.setHeader("cookie", cookie)),
    );

    expect({
      results,
      rows,
      lookups,
      authKeyFetches: after.started - before.started,
      actor,
      session: [session.status, String.includes(ownerEmail)(session.text)],
      signOut: signedOut.status,
      replayed: [replayed.status, replayed.text],
    }).toStrictEqual({
      results: {
        me: '503 {"_tag":"BackofficeUnavailable"}',
        create: '503 {"_tag":"BackofficeUnavailable"}',
        login: "503 ",
      },
      rows: [],
      lookups: 0,
      authKeyFetches: 0,
      actor: "Success",
      session: [200, true],
      signOut: 200,
      replayed: [200, "null"],
    });
  }),
  { timeout: 120_000 },
);
