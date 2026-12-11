import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Function from "effect/Function";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { BetterAuth, Memory } from "@alchemy.run/better-auth";
import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import { makeAuthOptions } from "@pourover/auth/AuthOptions";

import { cloudflareDomainProviders } from "../../src/providers.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import * as Backoffice from "./backoffice/client.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: cloudflareDomainProviders,
  state: Alchemy.localState(),
  dev: true,
});

const Stack = Backoffice.backofficeStack("PouroverBackofficeAdmission", Backoffice.configuredBackoffice, "generated");

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

const otherSuperadminEmail = "other-admin@example.test";

const adminRoutes = [
  "/admin/ban-user",
  "/admin/create-user",
  "/admin/has-permission",
  "/admin/impersonate-user",
  "/admin/list-user-sessions",
  "/admin/remove-user",
  "/admin/revoke-user-session",
  "/admin/revoke-user-sessions",
  "/admin/set-role",
  "/admin/set-user-password",
  "/admin/stop-impersonating",
  "/admin/unban-user",
  "/admin/update-user",
  "/admin/get-user",
  "/admin/list-users",
];

const endedLabel = (elapsed: number) => {
  if (elapsed >= 6000) {
    return `${elapsed} ms`;
  }

  return elapsed >= 2_900 ? "at the deadline" : "before it";
};

test(
  "admits only the owner's two credentials, closes admin HTTP, follows key rotation and fails closed on key outages",
  Effect.gen(function* () {
    const { gateway, probe, keys } = yield* stack;
    const k1 = yield* Backoffice.makeSigner("k1");
    const k2 = yield* Backoffice.makeSigner("k2");

    yield* HttpClientRequest.get(`${keys}/__fixture`).pipe(Backoffice.send, Backoffice.ready);
    yield* Backoffice.ready(Backoffice.viaBinding(probe, "GET", "/__control"));
    yield* HttpClientRequest.get(`${gateway}/api/auth/get-session`).pipe(Backoffice.send, Backoffice.ready);
    yield* Backoffice.setKeys(keys, Backoffice.keySet(k1));

    const ownerCookie = yield* Backoffice.signUpAndIn(gateway, probe, Backoffice.ownerEmail, "superadmin");
    const clientCookie = yield* Backoffice.signUpAndIn(gateway, probe, Backoffice.clientEmail, "client");
    const ownerAssertion = yield* Backoffice.assertionFor(k1, Backoffice.ownerEmail);
    const clientAssertion = yield* Backoffice.assertionFor(k1, Backoffice.clientEmail);
    const before = yield* Backoffice.snapshot(probe);

    const admin = { cookie: ownerCookie, "cf-access-jwt-assertion": ownerAssertion, origin: gateway };

    const throughGateway = yield* Effect.forEach(
      adminRoutes,
      (route) =>
        Backoffice.postJson(
          `${gateway}/api/auth${route}`,
          { userId: "x", role: "superadmin", data: { name: "x" } },
          admin,
        ).pipe(Effect.map((answer) => `${route} ${answer.status}`)),
      { concurrency: 1 },
    );

    const variants = [
      "/api/auth/admin/set-role/",
      "/api/auth//admin/set-role",
      "/api/auth/Admin/set-role",
      "/api/auth/%61dmin/set-role",
      "/api/auth/admin%2Fset-role",
      "/api/auth/sign-in/../admin/set-role",
      "/api/auth/sign-in/%2e%2e/admin/set-role",
      "/api/auth/sign-in/email/",
      "/api/auth/SIGN-IN/email",
      "/api/AUTH/admin/set-role",
      "/auth/admin/set-role",
      "/api/admin/set-role",
    ];

    const throughBinding = yield* Effect.forEach(
      variants,
      (target) =>
        Backoffice.viaBinding(probe, "POST", target, admin).pipe(Effect.map((answer) => `${target} ${answer.status}`)),
      { concurrency: 1 },
    );

    const getAdmin = yield* Backoffice.viaBinding(probe, "GET", "/api/auth/admin/list-users", admin);
    const after = yield* Backoffice.snapshot(probe);

    const session = yield* Backoffice.send(
      HttpClientRequest.get(`${gateway}/api/auth/get-session`).pipe(HttpClientRequest.setHeader("cookie", ownerCookie)),
    );

    const roleWrite = yield* Backoffice.postJson(
      `${gateway}/api/auth/update-user`,
      { role: "client" },
      { cookie: clientCookie, origin: gateway },
    );

    const afterRoleWrite = yield* Backoffice.snapshot(probe);

    expect({
      throughGateway,
      throughBinding,
      getAdmin: getAdmin.status,
      unchanged: after === before,
      session: [session.status, Function.pipe(session.text, String.includes(Backoffice.ownerEmail))],
      roleWrite: [roleWrite.status !== 404, afterRoleWrite === before],
    }).toStrictEqual({
      throughGateway: Array.map(adminRoutes, (route) => `${route} 404`),
      throughBinding: Array.map(variants, (target) => `${target} 404`),
      getAdmin: 404,
      unchanged: true,
      session: [200, true],
      roleWrite: [true, true],
    });

    const forged = `${Function.pipe(ownerAssertion, String.slice(0, -4))}AAAA`;

    const credentials = yield* Effect.all(
      {
        ownerBoth: Backoffice.identity(probe, ownerAssertion, ownerCookie),
        replayedAgain: Backoffice.identity(probe, ownerAssertion, ownerCookie),
        cookieAlone: Backoffice.identity(probe, "", ownerCookie),
        assertionAlone: Backoffice.identity(probe, ownerAssertion, ""),
        forgedSignature: Backoffice.identity(probe, forged, ownerCookie),
        clientAssertion: Backoffice.identity(probe, clientAssertion, ownerCookie),
        clientCookie: Backoffice.identity(probe, ownerAssertion, clientCookie),
        clientBoth: Backoffice.identity(probe, clientAssertion, clientCookie),
        headerInPayload: Backoffice.nativeCall(probe, "GetBackofficeIdentity", {
          accessAssertion: ownerAssertion,
          cookie: ownerCookie,
          email: Backoffice.clientEmail,
          role: "superadmin",
        }),
        missingField: Backoffice.nativeCall(probe, "GetBackofficeIdentity", { cookie: ownerCookie }),
        actorStillWorks: Backoffice.nativeCall(probe, "GetActor", { cookie: ownerCookie }),
      },
      { concurrency: 1 },
    );

    expect(credentials).toStrictEqual({
      ownerBoth: `Success ${Backoffice.ownerEmail}`,
      replayedAgain: `Success ${Backoffice.ownerEmail}`,
      cookieAlone: "BackofficeUnauthorized",
      assertionAlone: "BackofficeUnauthorized",
      forgedSignature: "BackofficeUnauthorized",
      clientAssertion: "BackofficeForbidden",
      clientCookie: "BackofficeForbidden",
      clientBoth: "BackofficeForbidden",
      headerInPayload: `Success ${Backoffice.ownerEmail}`,
      missingField: expect.stringMatching(/^Other /u),
      actorStillWorks: "Success",
    });

    const noncriticalAssertion = yield* Backoffice.assertionFor(
      k1,
      Backoffice.ownerEmail,
      {},
      { "pourover-test": true },
    );

    const criticalAssertion = yield* Backoffice.assertionFor(
      k1,
      Backoffice.ownerEmail,
      {},
      { crit: ["pourover-test"], "pourover-test": true },
      { crit: { "pourover-test": true } },
    );

    const noncritical = yield* Backoffice.identity(probe, noncriticalAssertion, ownerCookie);
    const requestsBeforeCritical = yield* Backoffice.keyRequests(probe);
    const critical = yield* Backoffice.identity(probe, criticalAssertion, ownerCookie);
    const requestsAfterCritical = yield* Backoffice.keyRequests(probe);

    expect({
      noncritical,
      critical,
      criticalKeyRequests: requestsAfterCritical.started - requestsBeforeCritical.started,
    }).toStrictEqual({
      noncritical: `Success ${Backoffice.ownerEmail}`,
      critical: "BackofficeUnauthorized",
      criticalKeyRequests: 0,
    });

    const cookieSentinel = "pourover-cookie-sentinel";

    const malformedCookies = {
      "CR LF": `better-auth.session_token=${cookieSentinel}\r\nx-injected: 1`,
      NUL: `better-auth.session_token=${cookieSentinel}\u0000x`,
      "non-ByteString": `better-auth.session_token=${cookieSentinel}\u2603`,
    };

    const beforeMalformed = yield* Backoffice.snapshot(probe);

    const malformed = yield* Effect.forEach(
      Record.toEntries(malformedCookies),
      ([name, cookie]) =>
        Effect.all(
          {
            backoffice: Backoffice.nativeAnswer(probe, "GetBackofficeIdentity", {
              accessAssertion: ownerAssertion,
              cookie,
            }),
            actor: Backoffice.nativeAnswer(probe, "GetActor", { cookie }),
          },
          { concurrency: 1 },
        ).pipe(
          Effect.map(
            (result) =>
              [
                name,
                {
                  backoffice: result.backoffice.outcome,
                  actor: result.actor.outcome,
                  leaked:
                    Function.pipe(result.backoffice.text, String.includes(cookieSentinel)) ||
                    Function.pipe(result.actor.text, String.includes(cookieSentinel)),
                },
              ] as const,
          ),
        ),
      { concurrency: 1 },
    );

    const afterMalformed = yield* Backoffice.snapshot(probe);

    expect({ malformed: Record.fromEntries(malformed), unchanged: afterMalformed === beforeMalformed }).toStrictEqual({
      malformed: Record.map(malformedCookies, () => ({
        backoffice: "BackofficeUnauthorized",
        actor: "Success null",
        leaked: false,
      })),
      unchanged: true,
    });

    const byK2 = yield* Backoffice.assertionFor(k2, Backoffice.ownerEmail);
    const k1OnlyByK2 = yield* Backoffice.identity(probe, byK2, ownerCookie);
    const rotation = { k1Only: [credentials.ownerBoth, k1OnlyByK2] };

    const bothAssertions = Effect.forEach(
      [ownerAssertion, byK2],
      (assertion) => Backoffice.identity(probe, assertion, ownerCookie),
      { concurrency: 1 },
    );

    yield* Backoffice.setKeys(keys, Backoffice.keySet(k1, k2));
    const both = yield* bothAssertions;
    yield* Backoffice.setKeys(keys, Backoffice.keySet(k2));
    const k2Only = yield* bothAssertions;

    expect({ ...rotation, both, k2Only }).toStrictEqual({
      k1Only: [`Success ${Backoffice.ownerEmail}`, "BackofficeUnauthorized"],
      both: [`Success ${Backoffice.ownerEmail}`, `Success ${Backoffice.ownerEmail}`],
      k2Only: ["BackofficeUnauthorized", `Success ${Backoffice.ownerEmail}`],
    });

    const outage = Effect.fnUntraced(function* (mode: Schema.Json) {
      yield* Backoffice.setKeys(keys, mode);
      const requested = yield* Backoffice.keyRequests(probe);
      const started = yield* Clock.currentTimeMillis;
      const result = yield* Backoffice.identity(probe, byK2, ownerCookie);
      const finished = yield* Clock.currentTimeMillis;
      const elapsed = finished - started;
      const settled = yield* Backoffice.keyRequests(probe);

      return {
        result,
        ended: endedLabel(elapsed),
        signalAborted: settled.signalsAborted - requested.signalsAborted,
        bodyCancelled: settled.bodiesCancelled - requested.bodiesCancelled,
      };
    });

    const countsBefore = yield* Backoffice.fixtureCounts(keys);
    const requestsBefore = yield* Backoffice.keyRequests(probe);

    const outages = yield* Effect.all(
      {
        status: outage({ mode: "status", status: 503 }),
        redirect: outage({ mode: "redirect" }),
        malformed: outage({ mode: "keys", body: "{" }),
        stallHeaders: outage({ mode: "stall-headers" }),
        stallBody: outage({ mode: "stall-body" }),
      },
      { concurrency: 1 },
    );

    const countsAfter = yield* Backoffice.fixtureCounts(keys);
    const requestsAfter = yield* Backoffice.keyRequests(probe);

    yield* Effect.logInfo("Key fixture counts").pipe(Effect.annotateLogs({ before: countsBefore, after: countsAfter }));

    const unavailable = (counts: {
      readonly ended: string;
      readonly signalAborted: number;
      readonly bodyCancelled: number;
    }) => ({
      result: "BackofficeUnavailable",
      ended: counts.ended,
      signalAborted: counts.signalAborted,
      bodyCancelled: counts.bodyCancelled,
    });

    // The verifier's signal aborts only while its fetch is pending (`effect/src/internal/effect.ts:1305-1309`), so only
    // the stalled headers abort it.
    expect({ started: requestsAfter.started - requestsBefore.started, outages }).toStrictEqual({
      started: 5,
      outages: {
        status: unavailable({ ended: "before it", signalAborted: 0, bodyCancelled: 1 }),
        redirect: unavailable({ ended: "before it", signalAborted: 0, bodyCancelled: 1 }),
        malformed: unavailable({ ended: "before it", signalAborted: 0, bodyCancelled: 0 }),
        stallHeaders: unavailable({ ended: "at the deadline", signalAborted: 1, bodyCancelled: 0 }),
        stallBody: unavailable({ ended: "at the deadline", signalAborted: 0, bodyCancelled: 1 }),
      },
    });

    yield* Backoffice.setKeys(keys, { ...Backoffice.keySet(k2), mode: "slow-keys", millis: 400 });

    const overlapping = yield* Effect.forEach([1, 2, 3, 4, 5], () => Backoffice.identity(probe, byK2, ownerCookie), {
      concurrency: "unbounded",
    });

    expect(overlapping).toStrictEqual(Array.makeBy(5, () => `Success ${Backoffice.ownerEmail}`));

    const sessions = Effect.fnUntraced(function* (edit: Backoffice.ControlEdit) {
      yield* Backoffice.editUser(probe, { email: Backoffice.ownerEmail, ...edit });

      return yield* Backoffice.identity(probe, byK2, ownerCookie);
    });

    yield* Backoffice.setKeys(keys, Backoffice.keySet(k2));

    const sessionCases = yield* Effect.all(
      {
        roleChanged: sessions({ user: { role: "client" } }),
        restored: sessions({ user: { role: "superadmin" } }),
        unverified: sessions({ user: { emailVerified: false } }),
        verified: sessions({ user: { emailVerified: true } }),
        banned: sessions({ user: { banned: true } }),
        unbanned: sessions({ user: { banned: false } }),
        impersonated: sessions({ session: { impersonatedBy: "someone" } }),
        unimpersonated: sessions({ session: { impersonatedBy: null } }),
        expired: sessions({ session: { expiresAt: "2000-01-01T00:00:00.000Z" } }),
      },
      { concurrency: 1 },
    );

    const signedOutCookie = yield* Backoffice.signUpAndIn(gateway, probe, Backoffice.ownerEmail, "superadmin");

    yield* Backoffice.postJson(`${gateway}/api/auth/sign-out`, {}, { cookie: signedOutCookie, origin: gateway });

    const signedOut = yield* Backoffice.identity(probe, byK2, signedOutCookie);

    expect({ ...sessionCases, signedOut }).toStrictEqual({
      roleChanged: "BackofficeForbidden",
      restored: `Success ${Backoffice.ownerEmail}`,
      unverified: "BackofficeForbidden",
      verified: `Success ${Backoffice.ownerEmail}`,
      banned: "BackofficeForbidden",
      unbanned: `Success ${Backoffice.ownerEmail}`,
      impersonated: "BackofficeForbidden",
      unimpersonated: `Success ${Backoffice.ownerEmail}`,
      expired: "BackofficeUnauthorized",
      signedOut: "BackofficeUnauthorized",
    });

    const ownerAssertion2 = yield* Backoffice.assertionFor(k2, Backoffice.ownerEmail);
    const ownerCookie2 = yield* Backoffice.signUpAndIn(gateway, probe, Backoffice.ownerEmail, "superadmin");

    yield* Backoffice.setSessionOutage(probe, true);

    const storeOutage = yield* Effect.all(
      {
        backoffice: Backoffice.identity(probe, ownerAssertion2, ownerCookie2),
        actor: Backoffice.nativeCall(probe, "GetActor", { cookie: ownerCookie2 }),
      },
      { concurrency: 1 },
    );

    yield* Backoffice.setSessionOutage(probe, false);
    const storeRestored = yield* Backoffice.identity(probe, ownerAssertion2, ownerCookie2);

    expect({ storeOutage, storeRestored }).toStrictEqual({
      storeOutage: { backoffice: "BackofficeUnavailable", actor: "SessionLookupFailed" },
      storeRestored: `Success ${Backoffice.ownerEmail}`,
    });

    const otherCookie = yield* Backoffice.signUpAndIn(gateway, probe, otherSuperadminEmail, "superadmin");
    const otherAssertion = yield* Backoffice.assertionFor(k2, otherSuperadminEmail);

    const forgedHeaders = [
      ["cf-access-jwt-assertion", ownerAssertion2],
      ["cookie", ownerCookie2],
      ["x-backoffice-email", Backoffice.ownerEmail],
      ["x-pourover-gateway", "backoffice"],
    ] as const;

    const impersonation = yield* Effect.all(
      {
        forgedHeadersOnly: Backoffice.nativeCall(
          probe,
          "GetBackofficeIdentity",
          { accessAssertion: "", cookie: "" },
          forgedHeaders,
        ),
        forgedHeadersBesideClient: Backoffice.nativeCall(
          probe,
          "GetBackofficeIdentity",
          { accessAssertion: ownerAssertion2, cookie: clientCookie },
          forgedHeaders,
        ),
        otherSuperadminCookie: Backoffice.identity(probe, ownerAssertion2, otherCookie),
        otherSuperadminBoth: Backoffice.identity(probe, otherAssertion, otherCookie),
      },
      { concurrency: 1 },
    );

    expect({ impersonation }).toStrictEqual({
      impersonation: {
        forgedHeadersOnly: "BackofficeUnauthorized",
        forgedHeadersBesideClient: "BackofficeForbidden",
        otherSuperadminCookie: "BackofficeForbidden",
        otherSuperadminBoth: "BackofficeForbidden",
      },
    });

    yield* Backoffice.setKeys(keys, { mode: "stall-headers" });
    const beforeInterrupt = yield* Backoffice.keyRequests(probe);
    const fixtureBeforeInterrupt = yield* Backoffice.fixtureCounts(keys);

    const first = yield* Backoffice.identity(probe, ownerAssertion2, ownerCookie2).pipe(
      Effect.delay("750 millis"),
      Effect.forkChild,
    );

    const startedVerification = yield* Backoffice.keyRequests(probe).pipe(
      Effect.repeat({
        until: (requests) => requests.started > beforeInterrupt.started,
        schedule: Schedule.spaced("20 millis"),
      }),
      Effect.timeoutOrElse({
        duration: "2 seconds",
        orElse: () => Effect.die("Auth verification did not start before interruption"),
      }),
    );

    expect(startedVerification.started - beforeInterrupt.started).toBe(1);
    yield* Fiber.interrupt(first);
    const afterInterrupt = yield* Backoffice.keyRequests(probe);
    yield* Backoffice.setKeys(keys, Backoffice.keySet(k2));
    const started = yield* Clock.currentTimeMillis;

    const next = yield* Effect.all(
      [
        Backoffice.identity(probe, ownerAssertion2, ownerCookie2),
        Backoffice.identity(probe, ownerAssertion2, ownerCookie2),
      ],
      { concurrency: "unbounded" },
    );

    const finished = yield* Clock.currentTimeMillis;
    const nextMillis = finished - started;
    yield* Effect.sleep("3500 millis");
    const afterDeadline = yield* Backoffice.keyRequests(probe);
    const fixtureAfterDeadline = yield* Backoffice.fixtureCounts(keys);

    yield* Effect.logInfo("Interrupted first request").pipe(
      Effect.annotateLogs({
        abortedBeforeDeadline: afterInterrupt.signalsAborted - beforeInterrupt.signalsAborted,
        fixtureSawAbort: fixtureAfterDeadline.aborted - fixtureBeforeInterrupt.aborted,
        nextMillis,
      }),
    );

    expect({
      next,
      nextWithoutWaiting: nextMillis < 2500,
      started: afterDeadline.started - beforeInterrupt.started,
      abortedByDeadline: afterDeadline.signalsAborted - beforeInterrupt.signalsAborted,
    }).toStrictEqual({
      next: [`Success ${Backoffice.ownerEmail}`, `Success ${Backoffice.ownerEmail}`],
      nextWithoutWaiting: true,
      started: 3,
      abortedByDeadline: 1,
    });
  }),
  { timeout: 180_000 },
);

const createdValue = (text: string) => /"value":(\{[^}]*\})/u.exec(text)?.[1] ?? "";

test(
  "creates an employee account through the real auth binding only for a freshly admitted owner, and keeps admin HTTP closed",
  Effect.gen(function* () {
    const { gateway, probe, keys } = yield* stack;

    yield* HttpClientRequest.get(`${keys}/__fixture`).pipe(Backoffice.send, Backoffice.ready);
    yield* Backoffice.ready(Backoffice.viaBinding(probe, "GET", "/__control"));
    yield* HttpClientRequest.get(`${gateway}/api/auth/get-session`).pipe(Backoffice.send, Backoffice.ready);

    const k3 = yield* Backoffice.makeSigner("k3");
    yield* Backoffice.setKeys(keys, Backoffice.keySet(k3));

    const ownerCookie = yield* Backoffice.signUpAndIn(gateway, probe, Backoffice.ownerEmail, "superadmin");
    const clientCookie = yield* Backoffice.signUpAndIn(gateway, probe, Backoffice.clientEmail, "client");
    const ownerAssertion = yield* Backoffice.assertionFor(k3, Backoffice.ownerEmail);
    const clientAssertion = yield* Backoffice.assertionFor(k3, Backoffice.clientEmail);

    const create = (input: {
      readonly accessAssertion: string;
      readonly cookie: string;
      readonly email: string;
      readonly extra?: globalThis.Record<string, Schema.Json> | undefined;
    }) => {
      const payload: globalThis.Record<string, Schema.Json> = {
        accessAssertion: input.accessAssertion,
        cookie: input.cookie,
        name: "Ada Lovelace",
        email: input.email,
      };

      if (input.extra !== undefined) {
        Object.assign(payload, input.extra);
      }

      return Backoffice.nativeAnswer(probe, "CreateEmployeeAccount", payload);
    };

    const created = yield* create({
      accessAssertion: ownerAssertion,
      cookie: ownerCookie,
      email: "  Ada@Example.TEST ",
    });

    const [stored] = yield* Backoffice.storedAccounts(probe, "ada@example.test");
    const mail = yield* Backoffice.sentMail(probe);

    const expectedValue = yield* Function.pipe(
      {
        userId: stored?.id,
        name: "Ada Lovelace",
        email: "ada@example.test",
        role: "client",
        emailVerified: false,
        status: "created",
      },
      Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown)),
    );

    expect({
      outcome: created.outcome,
      value: createdValue(created.text),
      stored,
      mailToEmployee: Array.filter(mail, (entry) => entry.to === "ada@example.test").length,
    }).toStrictEqual({
      outcome: "Success ada@example.test",
      value: expectedValue,
      stored: {
        id: expect.any(globalThis.String),
        email: "ada@example.test",
        name: "Ada Lovelace",
        role: "client",
        emailVerified: false,
        banned: false,
        status: "created",
        accountRows: 0,
        sessionRows: 0,
      },
      mailToEmployee: 0,
    });

    const refusedEmail = "refused@example.test";
    const forged = `${Function.pipe(ownerAssertion, String.slice(0, -4))}AAAA`;

    const credentials = yield* Effect.all(
      {
        forgedSignature: create({ accessAssertion: forged, cookie: ownerCookie, email: refusedEmail }),
        cookieAlone: create({ accessAssertion: "", cookie: ownerCookie, email: refusedEmail }),
        assertionAlone: create({ accessAssertion: ownerAssertion, cookie: "", email: refusedEmail }),
        clientAssertion: create({ accessAssertion: clientAssertion, cookie: ownerCookie, email: refusedEmail }),
        clientCookie: create({ accessAssertion: ownerAssertion, cookie: clientCookie, email: refusedEmail }),
        clientBoth: create({ accessAssertion: clientAssertion, cookie: clientCookie, email: refusedEmail }),
      },
      { concurrency: 1 },
    );

    const privileges = yield* Effect.forEach(
      [
        { role: "superadmin" },
        { status: "onboarded" },
        { password: "correct horse battery staple" },
        { data: { role: "superadmin" } },
        { emailVerified: true },
      ],
      (extra) =>
        Effect.all(
          [
            create({ accessAssertion: ownerAssertion, cookie: ownerCookie, email: refusedEmail, extra }),
            create({ accessAssertion: forged, cookie: ownerCookie, email: refusedEmail, extra }),
          ],
          { concurrency: 1 },
        ),
      { concurrency: 1 },
    );

    const refusedLookups = yield* Backoffice.emailLookups(probe, refusedEmail);
    const refusedRows = yield* Backoffice.storedAccounts(probe, refusedEmail);

    expect({
      credentials: Record.map(credentials, (answer) => answer.outcome),
      privileges: Array.map(privileges.flat(), (answer) => [
        Function.pipe(answer.outcome, String.startsWith("Other ")),
        Function.pipe(answer.text, String.includes('"_tag":"Die"')),
      ]),
      lookups: refusedLookups,
      rows: refusedRows,
    }).toStrictEqual({
      credentials: {
        forgedSignature: "BackofficeUnauthorized",
        cookieAlone: "BackofficeUnauthorized",
        assertionAlone: "BackofficeUnauthorized",
        clientAssertion: "BackofficeForbidden",
        clientCookie: "BackofficeForbidden",
        clientBoth: "BackofficeForbidden",
      },
      privileges: Array.makeBy(10, () => [true, true]),
      lookups: 0,
      rows: [],
    });

    const graceEmail = "grace@example.test";

    yield* Backoffice.editUser(probe, { email: Backoffice.ownerEmail, user: { role: "client" } });
    const demoted = yield* create({ accessAssertion: ownerAssertion, cookie: ownerCookie, email: graceEmail });
    yield* Backoffice.editUser(probe, { email: Backoffice.ownerEmail, user: { role: "superadmin" } });
    yield* Backoffice.postJson(`${gateway}/api/auth/sign-out`, {}, { cookie: ownerCookie, origin: gateway });
    const revoked = yield* create({ accessAssertion: ownerAssertion, cookie: ownerCookie, email: graceEmail });
    const lookupsWhileRefused = yield* Backoffice.emailLookups(probe, graceEmail);
    const rowsWhileRefused = yield* Backoffice.storedAccounts(probe, graceEmail);
    const freshCookie = yield* Backoffice.signUpAndIn(gateway, probe, Backoffice.ownerEmail, "superadmin");
    const restored = yield* create({ accessAssertion: ownerAssertion, cookie: freshCookie, email: graceEmail });

    expect({
      demoted: demoted.outcome,
      revoked: revoked.outcome,
      lookupsWhileRefused,
      rowsWhileRefused,
      restored: restored.outcome,
    }).toStrictEqual({
      demoted: "BackofficeForbidden",
      revoked: "BackofficeUnauthorized",
      lookupsWhileRefused: 0,
      rowsWhileRefused: [],
      restored: `Success ${graceEmail}`,
    });

    const [publicClient] = yield* Backoffice.storedAccounts(probe, Backoffice.clientEmail);

    const duplicate = yield* create({
      accessAssertion: ownerAssertion,
      cookie: freshCookie,
      email: Backoffice.clientEmail,
    });

    const afterDuplicate = yield* Backoffice.storedAccounts(probe, Backoffice.clientEmail);

    const lostEmail = "lost@example.test";

    const lost = yield* Backoffice.nativeLostAnswer(probe, "CreateEmployeeAccount", {
      accessAssertion: ownerAssertion,
      cookie: freshCookie,
      name: "Lost Reply",
      email: lostEmail,
    });

    const committed = yield* Backoffice.storedAccounts(probe, lostEmail);

    const retried = yield* Backoffice.nativeAnswer(probe, "CreateEmployeeAccount", {
      accessAssertion: ownerAssertion,
      cookie: freshCookie,
      name: "Lost Reply Again",
      email: lostEmail,
    });

    const afterRetry = yield* Backoffice.storedAccounts(probe, lostEmail);

    expect({ duplicate: duplicate.outcome, afterDuplicate, lost, retried: retried.outcome, afterRetry }).toStrictEqual({
      duplicate: `EmployeeAlreadyExists ${publicClient?.id}`,
      afterDuplicate: [publicClient],
      lost: { status: 502, text: "" },
      retried: `EmployeeAlreadyExists ${committed[0]?.id}`,
      afterRetry: [{ ...committed[0], name: "Lost Reply", status: "created", role: "client", emailVerified: false }],
    });

    const httpEmail = "http@example.test";
    const admin = { cookie: freshCookie, "cf-access-jwt-assertion": ownerAssertion, origin: gateway };
    const body = { name: "Through HTTP", email: httpEmail };
    const throughGateway = yield* Backoffice.postJson(`${gateway}/api/auth/admin/create-user`, body, admin);
    const throughBinding = yield* Backoffice.viaBinding(probe, "POST", "/api/auth/admin/create-user", admin);

    const cookieSentinel = "better-auth.session_token=pourover-create-cookie-sentinel";
    const assertionSentinel = "pourover-create-assertion-sentinel";

    const sentinel = yield* create({
      accessAssertion: assertionSentinel,
      cookie: cookieSentinel,
      email: "sentinel@example.test",
    });

    const httpRows = yield* Backoffice.storedAccounts(probe, httpEmail);

    const answers = Array.map(
      [
        created,
        ...Record.values(credentials),
        ...privileges.flat(),
        demoted,
        revoked,
        restored,
        duplicate,
        retried,
        sentinel,
      ],
      (answer) => answer.text,
    );

    expect({
      throughGateway: [throughGateway.status, throughGateway.text],
      throughBinding: [throughBinding.status, throughBinding.text],
      httpRows,
      sentinel: sentinel.outcome,
      leaked: Array.filter(answers, (text) =>
        Array.some(
          [ownerCookie, freshCookie, clientCookie, ownerAssertion, clientAssertion, "pourover-create-"],
          (marker) => Function.pipe(text, String.includes(marker)),
        ),
      ),
    }).toStrictEqual({
      throughGateway: [404, ""],
      throughBinding: [404, ""],
      httpRows: [],
      sentinel: "BackofficeUnauthorized",
      leaked: [],
    });
  }),
  { timeout: 180_000 },
);

const publicRoutes = [
  "GET /get-session",
  "GET /magic-link/verify",
  "GET /verify-email",
  "POST /change-password",
  "POST /request-password-reset",
  "POST /reset-password",
  "POST /revoke-other-sessions",
  "POST /revoke-sessions",
  "POST /send-verification-email",
  "POST /sign-in/email",
  "POST /sign-in/magic-link",
  "POST /sign-out",
  "POST /sign-up/email",
  "POST /update-user",
];

const methodsOf = (method: string | ReadonlyArray<string>): ReadonlyArray<string> => {
  if (method === "*") {
    return ["GET", "POST"];
  }

  return Predicate.isString(method) ? [method] : method;
};

const servedRoutes = Effect.gen(function* () {
  const auth = yield* BetterAuth({
    ...makeAuthOptions({
      mail: {
        // oxlint-disable-next-line effecttsgo/async-function -- Better Auth's sendMagicLink hook must return a Promise
        sendMagicLink: async () => {},
        // oxlint-disable-next-line effecttsgo/async-function -- Better Auth's sendVerificationEmail hook must return a Promise
        sendVerificationEmail: async () => {},
        // oxlint-disable-next-line effecttsgo/async-function -- Better Auth's sendResetPassword hook must return a Promise
        sendPasswordReset: async () => {},
      },
      logger: { disabled: true },
    }),
    baseURL: "http://localhost:3000",
    secret: "test-secret-test-secret-test-secret",
    migrate: false,
  });

  const instance = yield* auth.auth;

  const served = Array.flatMap(Record.values(instance.api), (endpoint): ReadonlyArray<string> =>
    Predicate.isString(endpoint.path)
      ? Array.map(methodsOf(endpoint.options.method), (method) => `${method} ${endpoint.path}`)
      : [],
  );

  return Array.sort(served, Order.String);
}).pipe(Effect.provide([Memory(), Alchemy.RuntimeContext.phantom]));

test(
  "in workerd, answers the closure 404 for every served Better Auth route but the public ones, through the gateway and the binding",
  Effect.gen(function* () {
    const { gateway, probe } = yield* stack;
    const served = yield* servedRoutes;
    const before = yield* Backoffice.snapshot(probe);

    const census = yield* Effect.forEach(
      served,
      (route) => {
        const [method, template = ""] = String.split(route, " ");
        const path = `/api/auth${Function.pipe(template, String.replace(":id", "x"), String.replace(":token", "x"))}`;
        const verb = method === "GET" ? "GET" : "POST";

        const viaGateway =
          verb === "GET"
            ? Backoffice.send(
                HttpClientRequest.get(`${gateway}${path}`).pipe(HttpClientRequest.setHeaders({ origin: gateway })),
              )
            : Backoffice.postJson(`${gateway}${path}`, {}, { origin: gateway });

        return Effect.all(
          {
            gateway: viaGateway,
            binding: Backoffice.viaBinding(probe, verb, path, { origin: gateway }),
          },
          { concurrency: 1 },
        ).pipe(
          Effect.map((result) => ({
            route,
            gateway: result.gateway.status === 404 && result.gateway.text === "" ? "closed" : "reached",
            binding: result.binding.status === 404 && result.binding.text === "" ? "closed" : "reached",
          })),
        );
      },
      { concurrency: 1 },
    );

    const after = yield* Backoffice.snapshot(probe);

    const outcome = (side: "gateway" | "binding", value: "closed" | "reached") =>
      Function.pipe(
        census,
        Array.filter((entry) => entry[side] === value),
        Array.map((entry) => entry.route),
      );

    yield* Effect.logInfo("Auth route census").pipe(
      Effect.annotateLogs({ served: served.length, public: publicRoutes.length }),
    );

    expect({
      unservedPublic: Array.filter(publicRoutes, (route) => !served.includes(route)),
      gatewayReached: outcome("gateway", "reached"),
      bindingReached: outcome("binding", "reached"),
      gatewayClosed: outcome("gateway", "closed"),
      bindingClosed: outcome("binding", "closed"),
      storeUnchanged: after === before,
    }).toStrictEqual({
      unservedPublic: [],
      gatewayReached: publicRoutes,
      bindingReached: publicRoutes,
      gatewayClosed: Array.filter(served, (route) => !publicRoutes.includes(route)),
      bindingClosed: Array.filter(served, (route) => !publicRoutes.includes(route)),
      storeUnchanged: true,
    });
  }),
  { timeout: 120_000 },
);

test(
  "the auth Worker's hourly cron at minute 17 deletes sessions expired past the grace, and keeps those within it and live ones",
  Effect.gen(function* () {
    const { auth, authCrons, gateway, probe } = yield* stack;

    yield* Backoffice.ready(Backoffice.viaBinding(probe, "GET", "/__control"));
    yield* HttpClientRequest.get(`${gateway}/api/auth/get-session`).pipe(Backoffice.send, Backoffice.ready);

    const pastGrace = "retention-past-grace@example.test";
    const withinGrace = "retention-within-grace@example.test";
    const live = "retention-live@example.test";

    yield* Effect.forEach(
      [pastGrace, withinGrace, live],
      (email) => Backoffice.signUpAndIn(gateway, probe, email, "client"),
      { concurrency: 1 },
    );

    const now = yield* DateTime.now;
    const expiredHoursAgo = (hours: number) => DateTime.formatIso(DateTime.subtract(now, { hours }));

    yield* Backoffice.editUser(probe, { email: pastGrace, session: { expiresAt: expiredHoursAgo(25) } });
    yield* Backoffice.editUser(probe, { email: withinGrace, session: { expiresAt: expiredHoursAgo(23) } });

    const scheduledTime = DateTime.toEpochMillis(now);

    const fired = yield* HttpClientRequest.post(
      `${auth}/cdn-cgi/handler/scheduled?cron=${encodeURIComponent("17 * * * *")}&time=${scheduledTime}`,
    ).pipe(Backoffice.send, Backoffice.ready);

    const text = yield* Backoffice.snapshot(probe);

    const stored = yield* Function.pipe(
      text,
      Schema.decodeEffect(
        Schema.fromJsonString(
          Schema.Struct({
            users: Schema.Array(Schema.Struct({ id: Schema.String, email: Schema.String })),
            sessions: Schema.Array(Schema.Struct({ userId: Schema.String })),
          }),
        ),
      ),
    );

    const sessionsOf = (email: string) =>
      Array.filter(stored.sessions, (session) =>
        Array.some(stored.users, (row) => row.id === session.userId && row.email === email),
      ).length;

    expect({
      authCrons,
      fired: { status: fired.status, text: fired.text },
      sessions: { pastGrace: sessionsOf(pastGrace), withinGrace: sessionsOf(withinGrace), live: sessionsOf(live) },
    }).toStrictEqual({
      authCrons: ["17 * * * *"],
      fired: { status: 200, text: "ok" },
      sessions: { pastGrace: 0, withinGrace: 1, live: 1 },
    });
  }),
  { timeout: 120_000 },
);
