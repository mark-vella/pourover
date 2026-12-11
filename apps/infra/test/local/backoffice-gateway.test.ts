import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Function from "effect/Function";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as Test from "@alchemy.run/test/Vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect } from "@effect/vitest";

import { cloudflareDomainProviders } from "../../src/providers.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import * as Backoffice from "./backoffice/client.ts";
import { resolvedWorkers } from "./resolvedWorkers.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: cloudflareDomainProviders,
  state: Alchemy.localState(),
  dev: true,
});

// The real gateway in front of the real auth Worker implementation, on Better Auth's memory adapter, with its mail kept
// where the probe can read it (`backoffice/auth/worker.ts`).
const Stack = Backoffice.backofficeStack("PouroverBackofficeGateway", Backoffice.configuredBackoffice, "generated");

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

const otherSuperadminEmail = "other-admin@example.test";

type Method = "GET" | "POST" | "PUT" | "DELETE";

type RequestHeaders = globalThis.Record<string, string>;

const request = (
  url: string,
  options: { readonly method: Method; readonly headers: RequestHeaders; readonly body?: string | undefined },
) =>
  Backoffice.send(
    Function.pipe(
      url,
      HttpClientRequest.make(options.method),
      HttpClientRequest.setHeaders(options.headers),
      options.body === undefined
        ? Function.identity
        : HttpClientRequest.setBody(HttpBody.text(options.body, "application/json")),
    ),
  );

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const requestJson = (
  url: string,
  options: { readonly method: Method; readonly headers: RequestHeaders; readonly body: Schema.Json },
) =>
  encodeJson(options.body).pipe(
    Effect.flatMap((text) => request(url, { method: options.method, headers: options.headers, body: text })),
  );

const seen = (answer: Backoffice.Answer) => `${answer.status} ${answer.text}`;

const setNativeMode = (probe: string, mode: string) =>
  HttpClientRequest.post(`${probe}/fetch`).pipe(
    HttpClientRequest.setHeaders({ "x-auth-target": "/__control/native" }),
    HttpClientRequest.bodyJson({ mode }),
    Effect.flatMap(Backoffice.send),
  );

const signUp = (gateway: string, email: string) =>
  Backoffice.postJson(
    `${gateway}/api/auth/sign-up/email`,
    { email, password: Backoffice.password, name: email },
    { origin: gateway },
  ).pipe(
    Effect.retry({
      while: (error) => Predicate.isTagged(error, "HttpClientError"),
      schedule: Schedule.spaced("1 second"),
      times: 20,
    }),
  );

const idOf = (probe: string, email: string) =>
  Backoffice.storedAccounts(probe, email).pipe(
    Effect.map((rows) =>
      Function.pipe(
        rows,
        Array.map((row) => row.id),
        Array.join(","),
      ),
    ),
  );

test(
  "serves the owner's identity and employee creation through the private gateway, and nothing else",
  Effect.gen(function* () {
    const { gateway, probe, keys, website } = yield* stack;
    const k1 = yield* Backoffice.makeSigner("k1");

    yield* HttpClientRequest.get(`${keys}/__fixture`).pipe(Backoffice.send, Backoffice.ready);
    yield* Backoffice.ready(Backoffice.viaBinding(probe, "GET", "/__control"));
    yield* HttpClientRequest.get(`${gateway}/api/auth/get-session`).pipe(Backoffice.send, Backoffice.ready);
    yield* HttpClientRequest.get(`${website}/api/backoffice/me`).pipe(Backoffice.send, Backoffice.ready);
    yield* Backoffice.setKeys(keys, Backoffice.keySet(k1));

    yield* signUp(gateway, Backoffice.ownerEmail);
    yield* Backoffice.editUser(probe, {
      email: Backoffice.ownerEmail,
      user: { role: "superadmin", emailVerified: true },
    });
    yield* signUp(gateway, Backoffice.clientEmail);
    yield* Backoffice.editUser(probe, { email: Backoffice.clientEmail, user: { emailVerified: true } });
    yield* signUp(gateway, otherSuperadminEmail);
    yield* Backoffice.editUser(probe, {
      email: otherSuperadminEmail,
      user: { role: "superadmin", emailVerified: true },
    });

    const ownerId = yield* idOf(probe, Backoffice.ownerEmail);
    const ownerAssertion = yield* Backoffice.assertionFor(k1, Backoffice.ownerEmail);
    const clientAssertion = yield* Backoffice.assertionFor(k1, Backoffice.clientEmail);
    const otherAssertion = yield* Backoffice.assertionFor(k1, otherSuperadminEmail);
    const signIn = yield* encodeJson({ email: Backoffice.ownerEmail, password: Backoffice.password });
    const fromWebsite = { origin: website, "content-type": "application/json" };

    const login = (email: string, auth: { readonly assertion: string; readonly origin?: string | undefined }) =>
      requestJson(`${website}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { origin: auth.origin ?? website, "cf-access-jwt-assertion": auth.assertion },
        body: { email, password: Backoffice.password },
      });

    const loginRefusals = yield* Effect.all(
      {
        noAssertion: request(`${website}/api/auth/sign-in/email`, {
          method: "POST",
          headers: fromWebsite,
          body: signIn,
        }).pipe(Effect.map(seen)),
        clientAssertion: login(Backoffice.ownerEmail, { assertion: clientAssertion }).pipe(Effect.map(seen)),
        foreignOrigin: login(Backoffice.ownerEmail, { assertion: ownerAssertion, origin: gateway }).pipe(
          Effect.map(seen),
        ),
        adminRoute: requestJson(`${website}/api/auth/admin/create-user`, {
          method: "POST",
          headers: { ...fromWebsite, "cf-access-jwt-assertion": ownerAssertion },
          body: { email: "admin-route@example.test", name: "x", password: Backoffice.password, role: "superadmin" },
        }).pipe(Effect.map(seen)),
      },
      { concurrency: 1 },
    );

    const ownerLogin = yield* login(Backoffice.ownerEmail, { assertion: ownerAssertion });
    const ownerCookie = ownerLogin.cookie;
    const otherLogin = yield* login(otherSuperadminEmail, { assertion: otherAssertion });
    const clientLogin = yield* login(Backoffice.clientEmail, { assertion: ownerAssertion });

    const adminRouteRows = yield* Backoffice.storedAccounts(probe, "admin-route@example.test");

    expect({
      loginRefusals,
      ownerLogin: [ownerLogin.status, Function.pipe(ownerCookie, String.includes("session_token="))],
      otherLogin: otherLogin.status,
      clientLogin: [clientLogin.status, Function.pipe(clientLogin.cookie, String.includes("session_token="))],
      adminRouteRows,
    }).toStrictEqual({
      loginRefusals: { noAssertion: "401 ", clientAssertion: "403 ", foreignOrigin: "403 ", adminRoute: "404 " },
      ownerLogin: [200, true],
      otherLogin: 403,
      clientLogin: [200, true],
      adminRouteRows: [],
    });

    const owner = { cookie: ownerCookie, "cf-access-jwt-assertion": ownerAssertion };
    const me = (headers: RequestHeaders) => request(`${website}/api/backoffice/me`, { method: "GET", headers });

    const create = (body: string, headers: RequestHeaders = owner) =>
      request(`${website}/api/backoffice/employees`, {
        method: "POST",
        headers: { ...fromWebsite, ...headers },
        body,
      });

    const createJson = (body: Schema.Json, headers: RequestHeaders = owner) =>
      encodeJson(body).pipe(Effect.flatMap((text) => create(text, headers)));

    const identity = yield* me(owner);
    const identityHeaders = yield* me({ ...owner, "cf-access-authenticated-user-email": Backoffice.clientEmail });

    expect({ identity: seen(identity), identityHeaders: seen(identityHeaders) }).toStrictEqual({
      identity: `200 {"userId":"${ownerId}","email":"${Backoffice.ownerEmail}"}`,
      identityHeaders: `200 {"userId":"${ownerId}","email":"${Backoffice.ownerEmail}"}`,
    });

    const created = yield* createJson({ name: "Ada Lovelace", email: "  Ada@Example.TEST " });
    const adaId = yield* idOf(probe, "ada@example.test");
    const duplicate = yield* createJson({ name: "Ada Again", email: "ADA@example.test" });
    const adaRows = yield* Backoffice.storedAccounts(probe, "ada@example.test");

    const adaMail = yield* Backoffice.sentMail(probe).pipe(
      Effect.map(Array.filter((entry) => entry.to === "ada@example.test")),
    );

    expect({ created: seen(created), duplicate: seen(duplicate), adaRows, adaMail }).toStrictEqual({
      created: `201 {"userId":"${adaId}","name":"Ada Lovelace","email":"ada@example.test","role":"client","emailVerified":false,"status":"created"}`,
      duplicate: `409 {"_tag":"EmployeeAlreadyExists","userId":"${adaId}"}`,
      adaRows: [
        {
          id: adaId,
          email: "ada@example.test",
          name: "Ada Lovelace",
          role: "client",
          emailVerified: false,
          banned: false,
          status: "created",
          accountRows: 0,
          sessionRows: 0,
        },
      ],
      adaMail: [],
    });

    const strictEmail = "strict@example.test";
    const strictKeysBefore = yield* Backoffice.keyRequests(probe);

    const strict = yield* Effect.all(
      {
        role: createJson({ name: "Strict", email: strictEmail, role: "superadmin" }),
        status: createJson({ name: "Strict", email: strictEmail, status: "onboarded" }),
        password: createJson({ name: "Strict", email: strictEmail, password: Backoffice.password }),
        data: createJson({ name: "Strict", email: strictEmail, data: { role: "superadmin" } }),
        emailVerified: createJson({ name: "Strict", email: strictEmail, emailVerified: true }),
        malformed: create(`{"name":"Strict","email":"${strictEmail}"`),
        notJson: create(`name=Strict&email=${strictEmail}`),
        untrimmedName: createJson({ name: " Strict ", email: strictEmail }),
        emptyName: createJson({ name: "", email: strictEmail }),
        longName: createJson({ name: Function.pipe("x", String.repeat(65)), email: strictEmail }),
        badEmail: createJson({ name: "Strict", email: "not-an-address" }),
        longEmail: createJson({ name: "Strict", email: `${Function.pipe("x", String.repeat(243))}@example.test` }),
        getEmployees: request(`${website}/api/backoffice/employees`, { method: "GET", headers: owner }),
        putEmployees: requestJson(`${website}/api/backoffice/employees`, {
          method: "PUT",
          headers: { ...fromWebsite, ...owner },
          body: { name: "Strict", email: strictEmail },
        }),
        postMe: request(`${website}/api/backoffice/me`, {
          method: "POST",
          headers: { ...fromWebsite, ...owner },
          body: "{}",
        }),
      },
      { concurrency: 1 },
    ).pipe(Effect.map(Record.map(seen)));

    const strictKeysAfter = yield* Backoffice.keyRequests(probe);
    const strictRows = yield* Backoffice.storedAccounts(probe, strictEmail);
    const strictLookups = yield* Backoffice.emailLookups(probe, strictEmail);

    expect({
      strict,
      strictRows,
      strictLookups,
      authAdmissions: strictKeysAfter.started - strictKeysBefore.started,
    }).toStrictEqual({
      strict: {
        role: "400 ",
        status: "400 ",
        password: "400 ",
        data: "400 ",
        emailVerified: "400 ",
        malformed: "400 ",
        notJson: "400 ",
        untrimmedName: "400 ",
        emptyName: "400 ",
        longName: "400 ",
        badEmail: "400 ",
        longEmail: "400 ",
        getEmployees: "404 ",
        putEmployees: "404 ",
        postMe: "404 ",
      },
      strictRows: [],
      strictLookups: 0,
      authAdmissions: 0,
    });

    const refusedEmail = "refused@example.test";
    const refusedBody = yield* encodeJson({ name: "Refused", email: refusedEmail });
    const forged = `${Function.pipe(ownerAssertion, String.slice(0, -4))}AAAA`;
    const wrongAudience = yield* Backoffice.assertionFor(k1, Backoffice.ownerEmail, { aud: ["another-application"] });
    const expired = yield* Backoffice.assertionFor(k1, Backoffice.ownerEmail, { iat: 1_000, nbf: 1_000, exp: 2_000 });
    const refusalKeysBefore = yield* Backoffice.keyRequests(probe);

    const beforeAuth = yield* Effect.all(
      {
        noAssertion: create(refusedBody, { cookie: ownerCookie }),
        forged: create(refusedBody, { cookie: ownerCookie, "cf-access-jwt-assertion": forged }),
        wrongAudience: create(refusedBody, { cookie: ownerCookie, "cf-access-jwt-assertion": wrongAudience }),
        expired: create(refusedBody, { cookie: ownerCookie, "cf-access-jwt-assertion": expired }),
        clientAssertion: create(refusedBody, { cookie: ownerCookie, "cf-access-jwt-assertion": clientAssertion }),
        forgedEmailHeader: create(refusedBody, {
          cookie: ownerCookie,
          "cf-access-jwt-assertion": clientAssertion,
          "cf-access-authenticated-user-email": Backoffice.ownerEmail,
        }),
        foreignOrigin: request(`${website}/api/backoffice/employees`, {
          method: "POST",
          headers: { ...owner, origin: gateway, "content-type": "application/json" },
          body: refusedBody,
        }),
        noOrigin: request(`${website}/api/backoffice/employees`, {
          method: "POST",
          headers: { ...owner, "content-type": "application/json" },
          body: refusedBody,
        }),
        meNoAssertion: me({ cookie: ownerCookie }),
        meClientAssertion: me({ cookie: ownerCookie, "cf-access-jwt-assertion": clientAssertion }),
      },
      { concurrency: 1 },
    ).pipe(Effect.map(Record.map(seen)));

    const refusalKeysAfter = yield* Backoffice.keyRequests(probe);

    const atAuth = yield* Effect.all(
      {
        clientCookie: create(refusedBody, { cookie: clientLogin.cookie, "cf-access-jwt-assertion": ownerAssertion }),
        noCookie: create(refusedBody, { "cf-access-jwt-assertion": ownerAssertion }),
        meClientCookie: me({ cookie: clientLogin.cookie, "cf-access-jwt-assertion": ownerAssertion }),
      },
      { concurrency: 1 },
    ).pipe(Effect.map(Record.map(seen)));

    const refusedRows = yield* Backoffice.storedAccounts(probe, refusedEmail);
    const refusedLookups = yield* Backoffice.emailLookups(probe, refusedEmail);

    expect({
      beforeAuth,
      authAdmissionsBeforeAuth: refusalKeysAfter.started - refusalKeysBefore.started,
      atAuth,
      refusedRows,
      refusedLookups,
    }).toStrictEqual({
      beforeAuth: {
        noAssertion: '401 {"_tag":"BackofficeUnauthorized"}',
        forged: '401 {"_tag":"BackofficeUnauthorized"}',
        wrongAudience: '401 {"_tag":"BackofficeUnauthorized"}',
        expired: '401 {"_tag":"BackofficeUnauthorized"}',
        clientAssertion: '403 {"_tag":"BackofficeForbidden"}',
        forgedEmailHeader: '403 {"_tag":"BackofficeForbidden"}',
        foreignOrigin: '403 {"_tag":"BackofficeForbidden"}',
        noOrigin: '403 {"_tag":"BackofficeForbidden"}',
        meNoAssertion: '401 {"_tag":"BackofficeUnauthorized"}',
        meClientAssertion: '403 {"_tag":"BackofficeForbidden"}',
      },
      authAdmissionsBeforeAuth: 0,
      atAuth: {
        clientCookie: '403 {"_tag":"BackofficeForbidden"}',
        noCookie: '401 {"_tag":"BackofficeUnauthorized"}',
        meClientCookie: '403 {"_tag":"BackofficeForbidden"}',
      },
      refusedRows: [],
      refusedLookups: 0,
    });

    const repeated = Effect.fnUntraced(function* (mode: string, email: string) {
      const freshLogin = yield* login(Backoffice.ownerEmail, { assertion: ownerAssertion });

      yield* setNativeMode(probe, mode);

      const answer = yield* createJson(
        { name: "Between", email },
        {
          cookie: freshLogin.cookie,
          "cf-access-jwt-assertion": ownerAssertion,
        },
      );

      const rows = yield* Backoffice.storedAccounts(probe, email);
      const lookups = yield* Backoffice.emailLookups(probe, email);

      return [seen(answer), rows.length, lookups];
    });

    const revokedBetween = yield* repeated("revoke-after-identity", "revoked-between@example.test");
    const demotedBetween = yield* repeated("demote-after-identity", "demoted-between@example.test");
    yield* Backoffice.editUser(probe, { email: Backoffice.ownerEmail, user: { role: "superadmin" } });
    yield* Backoffice.editUser(probe, { email: otherSuperadminEmail, user: { role: "superadmin" } });

    expect({ revokedBetween, demotedBetween, otherCookie: otherLogin.cookie === "" }).toStrictEqual({
      revokedBetween: ['401 {"_tag":"BackofficeUnauthorized"}', 0, 0],
      demotedBetween: ['403 {"_tag":"BackofficeForbidden"}', 0, 0],
      otherCookie: true,
    });

    const freshLogin = yield* login(Backoffice.ownerEmail, { assertion: ownerAssertion });
    const freshOwner = { cookie: freshLogin.cookie, "cf-access-jwt-assertion": ownerAssertion };

    yield* setNativeMode(probe, "lose-create-reply");

    const lost = yield* createJson({ name: "Lost Reply", email: "lost@example.test" }, freshOwner);
    const lostId = yield* idOf(probe, "lost@example.test");
    const retried = yield* createJson({ name: "Lost Retry", email: "Lost@Example.test" }, freshOwner);
    const lostRows = yield* Backoffice.storedAccounts(probe, "lost@example.test");

    expect({
      lost: seen(lost),
      retried: seen(retried),
      lostNames: Array.map(lostRows, (row) => row.name),
    }).toStrictEqual({
      lost: '503 {"_tag":"EmployeeCreationUnavailable"}',
      retried: `409 {"_tag":"EmployeeAlreadyExists","userId":"${lostId}"}`,
      lostNames: ["Lost Reply"],
    });

    yield* setNativeMode(probe, "outage");

    const bindingOutage = yield* Effect.all(
      {
        me: me(freshOwner).pipe(Effect.map(seen)),
        create: createJson({ name: "Outage", email: "outage@example.test" }, freshOwner).pipe(Effect.map(seen)),
      },
      { concurrency: 1 },
    );

    yield* setNativeMode(probe, "normal");
    yield* Backoffice.setKeys(keys, { mode: "status", status: 503 });
    const keyOutage = yield* me(freshOwner).pipe(Effect.map(seen));
    yield* Backoffice.setKeys(keys, Backoffice.keySet(k1));

    yield* Backoffice.setSessionOutage(probe, true);
    const storeOutage = yield* me(freshOwner).pipe(Effect.map(seen));
    yield* Backoffice.setSessionOutage(probe, false);

    yield* setNativeMode(probe, "defect");
    const defect = yield* me(freshOwner).pipe(Effect.map(seen));
    yield* setNativeMode(probe, "normal");

    yield* setNativeMode(probe, "stall-once");

    const stallStarted = yield* Clock.currentTimeMillis;
    const stalled = yield* me(freshOwner).pipe(Effect.map(seen));
    const stallEnded = yield* Clock.currentTimeMillis;
    const stallMillis = stallEnded - stallStarted;

    yield* Effect.logInfo("Stalled native call").pipe(Effect.annotateLogs({ stallMillis }));

    const restored = yield* createJson({ name: "Restored", email: "outage@example.test" }, freshOwner);
    const restoredId = yield* idOf(probe, "outage@example.test");

    expect({
      bindingOutage,
      keyOutage,
      storeOutage,
      defect,
      stalled,
      atDeadline: stallMillis >= 1_900 && stallMillis < 5_000,
      restored: seen(restored),
    }).toStrictEqual({
      bindingOutage: {
        me: '503 {"_tag":"BackofficeUnavailable"}',
        create: '503 {"_tag":"BackofficeUnavailable"}',
      },
      keyOutage: '503 {"_tag":"BackofficeUnavailable"}',
      storeOutage: '503 {"_tag":"BackofficeUnavailable"}',
      defect: "500 ",
      stalled: '503 {"_tag":"BackofficeUnavailable"}',
      atDeadline: true,
      restored: `201 {"userId":"${restoredId}","name":"Restored","email":"outage@example.test","role":"client","emailVerified":false,"status":"created"}`,
    });

    yield* Backoffice.setKeys(keys, { ...Backoffice.keySet(k1), mode: "slow-keys", millis: 400 });

    const overlapping = yield* Effect.forEach([1, 2, 3, 4, 5, 6], () => me(freshOwner).pipe(Effect.map(seen)), {
      concurrency: "unbounded",
    });

    const beforeInterrupt = yield* Backoffice.gatewayKeyRequests(website);

    yield* Backoffice.setKeys(keys, { mode: "stall-headers" });
    const first = yield* Effect.forkChild(me(freshOwner));

    const pendingVerification = yield* Backoffice.gatewayKeyRequests(website).pipe(
      Effect.repeat({
        until: (requests) => requests.started > beforeInterrupt.started && requests.pending === 1,
        schedule: Schedule.spaced("20 millis"),
      }),
      Effect.timeoutOrElse({
        duration: "2 seconds",
        orElse: () => Effect.die("Gateway verification did not become pending before interruption"),
      }),
    );

    expect(pendingVerification).toStrictEqual({ started: beforeInterrupt.started + 1, pending: 1 });
    yield* Fiber.interrupt(first);
    yield* Backoffice.setKeys(keys, Backoffice.keySet(k1));
    const started = yield* Clock.currentTimeMillis;

    const next = yield* Effect.all([me(freshOwner), me(freshOwner)], { concurrency: "unbounded" }).pipe(
      Effect.map(Array.map(seen)),
    );

    const finished = yield* Clock.currentTimeMillis;
    const ownerIdentity = `200 {"userId":"${ownerId}","email":"${Backoffice.ownerEmail}"}`;

    expect({ overlapping, next, nextWithoutWaiting: finished - started < 2500 }).toStrictEqual({
      overlapping: Array.makeBy(6, () => ownerIdentity),
      next: [ownerIdentity, ownerIdentity],
      nextWithoutWaiting: true,
    });

    const clientGateway = yield* Effect.all(
      {
        me: request(`${gateway}/api/backoffice/me`, { method: "GET", headers: owner }).pipe(Effect.map(seen)),
        create: requestJson(`${gateway}/api/backoffice/employees`, {
          method: "POST",
          headers: { ...owner, origin: gateway, "content-type": "application/json" },
          body: { name: "Via Client", email: "via-client@example.test" },
        }).pipe(Effect.map(seen)),
      },
      { concurrency: 1 },
    );

    const viaClientRows = yield* Backoffice.storedAccounts(probe, "via-client@example.test");

    expect({ clientGateway, viaClientRows }).toStrictEqual({
      clientGateway: { me: "404 ", create: "404 " },
      viaClientRows: [],
    });

    const graph = yield* resolvedWorkers("PouroverBackofficeGateway", [
      "BackofficeGateway",
      "BackofficeWebsiteFixture",
      "Api",
      "Auth",
      "Onboarding",
    ]);

    const onboardingWorker = Function.pipe(
      Array.findFirst(graph, (entry) => entry.worker === "Onboarding"),
      Option.map((entry) => entry.workerName),
      Option.getOrElse(() => "missing"),
    );

    const onboardingObjects = yield* Effect.forEach(
      ["Onboarding.Domain", "CaseErasureLedger"],
      (namespace) => Backoffice.durableObjectFiles(`${onboardingWorker}-${namespace}`),
      { concurrency: 1 },
    );

    const accessConfig = [
      "BACKOFFICE_ACCESS_AUDIENCE",
      "BACKOFFICE_ACCESS_ISSUER",
      "BACKOFFICE_OWNER_EMAIL",
      "PUBLIC_BACKOFFICE_URL",
    ];

    expect({
      graph: Array.map(graph, (entry) => ({
        worker: entry.worker,
        workersDev: entry.workersDev,
        domain: entry.domain,
        routes: entry.routes,
        services: entry.services,
        durableObjects: entry.durableObjects,
        plainText: entry.plainText,
      })),
      onboardingObjects,
    }).toStrictEqual({
      graph: [
        {
          worker: "BackofficeGateway",
          workersDev: false,
          domain: null,
          routes: [],
          services: ["AccessKeyFixture", "Auth"],
          durableObjects: [],
          plainText: accessConfig,
        },
        {
          worker: "BackofficeWebsiteFixture",
          workersDev: null,
          domain: null,
          routes: [],
          services: ["BackofficeGateway"],
          durableObjects: [],
          plainText: [],
        },
        {
          worker: "Api",
          workersDev: { enabled: true, previewsEnabled: false },
          domain: null,
          routes: [],
          services: ["Auth", "Onboarding"],
          durableObjects: [],
          plainText: [],
        },
        {
          worker: "Auth",
          workersDev: false,
          domain: null,
          routes: [],
          services: ["AccessKeyFixture"],
          durableObjects: [],
          plainText: accessConfig,
        },
        {
          worker: "Onboarding",
          workersDev: null,
          domain: null,
          routes: [],
          services: ["Auth"],
          // Domain keeps every object of the model, its views' runs and its directory included, in one class named after
          // the model (`@alchemy.run/domain/src/Cloudflare/Version.ts:3-12`).
          durableObjects: ["CaseErasureLedger", "Onboarding.Domain"],
          plainText: [],
        },
      ],
      onboardingObjects: [[], []],
    });

    const sentinels = [ownerCookie, ownerAssertion, freshOwner.cookie, Backoffice.password];

    const replies = [
      ...Record.values(loginRefusals),
      seen(identity),
      seen(created),
      seen(duplicate),
      ...Record.values(strict),
      ...Record.values(beforeAuth),
      ...Record.values(atAuth),
      seen(lost),
      seen(retried),
      ...Record.values(bindingOutage),
      keyOutage,
      storeOutage,
      defect,
      stalled,
    ];

    expect(
      Array.filter(replies, (reply) =>
        Array.some(sentinels, (sentinel) => Function.pipe(reply, String.includes(sentinel))),
      ),
    ).toStrictEqual([]);
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- this test is the entry point that reads the stack's local state; it provides Node's file system there.
  }).pipe(Effect.provide(NodeServices.layer)),
  { timeout: 240_000 },
);

const newPassword = "a fresh password for the reset";

const resetEmail = "reset-client@example.test";

class ResetMailMissing extends Schema.TaggedError<ResetMailMissing, { readonly brand: unique symbol }>()(
  "ResetMailMissing",
  {},
) {}

test(
  "resets a password through the gateway from the mailed link, ends every session, and signs in with the new one",
  Effect.gen(function* () {
    const { gateway, probe } = yield* stack;
    const origin = { origin: gateway };

    const resetLinkFor = (email: string) =>
      Backoffice.sentMail(probe).pipe(
        Effect.flatMap((mail) =>
          Effect.fromOption(Array.findLast(mail, (entry) => entry.kind === "password-reset" && entry.to === email)),
        ),
        Effect.mapError(() => ResetMailMissing.make({})),
        Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 25 }),
      );

    const sessionOf = (cookie: string) =>
      Backoffice.send(
        HttpClientRequest.get(`${gateway}/api/auth/get-session`).pipe(HttpClientRequest.setHeader("cookie", cookie)),
      ).pipe(Effect.map((answer) => answer.text));

    yield* Backoffice.ready(Backoffice.viaBinding(probe, "GET", "/__control"));
    yield* HttpClientRequest.get(`${gateway}/api/auth/get-session`).pipe(Backoffice.send, Backoffice.ready);

    const laptop = yield* Backoffice.signUpAndIn(gateway, probe, resetEmail, "client");

    const phone = yield* Backoffice.postJson(
      `${gateway}/api/auth/sign-in/email`,
      { email: resetEmail, password: Backoffice.password },
      origin,
    );

    const requested = yield* Backoffice.postJson(
      `${gateway}/api/auth/request-password-reset`,
      { email: resetEmail },
      origin,
    );

    const link = yield* resetLinkFor(resetEmail);
    const linkUrl = new URL(link.url);
    const maybeToken = Option.fromNullishOr(linkUrl.searchParams.get("token"));

    // Better Auth's own link, with the token in its path, stays closed.
    const betterAuthLink = yield* Backoffice.send(
      HttpClientRequest.get(
        `${gateway}/api/auth/reset-password/${Option.getOrElse(maybeToken, () => "")}?callbackURL=%2Freset-password`,
      ),
    );

    const reset = yield* Backoffice.postJson(
      `${gateway}/api/auth/reset-password`,
      { token: Option.getOrElse(maybeToken, () => ""), newPassword },
      origin,
    );

    const laptopSession = yield* sessionOf(laptop);
    const phoneSession = yield* sessionOf(phone.cookie);

    const oldPassword = yield* Backoffice.postJson(
      `${gateway}/api/auth/sign-in/email`,
      { email: resetEmail, password: Backoffice.password },
      origin,
    );

    const signedIn = yield* Backoffice.postJson(
      `${gateway}/api/auth/sign-in/email`,
      { email: resetEmail, password: newPassword },
      origin,
    );

    const newSession = yield* sessionOf(signedIn.cookie);

    expect({
      requested: requested.status,
      link: { origin: linkUrl.origin, path: linkUrl.pathname, token: Option.isSome(maybeToken) },
      betterAuthLink: betterAuthLink.status,
      reset: reset.status,
      laptopSession,
      phoneSession,
      oldPassword: oldPassword.status,
      signedIn: signedIn.status,
      newSession: Function.pipe(newSession, String.includes(`"email":"${resetEmail}"`)),
    }).toStrictEqual({
      requested: 200,
      link: { origin: new URL(gateway).origin, path: "/reset-password", token: true },
      betterAuthLink: 404,
      reset: 200,
      laptopSession: "null",
      phoneSession: "null",
      oldPassword: 401,
      signedIn: 200,
      newSession: true,
    });
  }),
  { timeout: 120_000 },
);
