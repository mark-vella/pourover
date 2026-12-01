import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Schedule from "effect/Schedule";
import * as String from "effect/String";

import * as Test from "@alchemy.run/test/Vitest";
import { expect } from "@effect/vitest";

import { BACKOFFICE_ACCESS_ISSUER, BACKOFFICE_OWNER_EMAIL } from "@pourover/backend/access/BackofficeAccess";

import { cloudflareDomainProviders } from "../../src/providers.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import {
  assertionFor,
  backofficeStack,
  emailLookups,
  identity,
  keySet,
  makeSigner,
  nativeCall,
  ownerEmail,
  password,
  postJson,
  ready,
  send,
  sentMail,
  setKeys,
  signUpAndIn,
  storedAccounts,
  viaBinding,
} from "./backoffice/client.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: cloudflareDomainProviders,
  state: Alchemy.localState(),
  dev: true,
});

const Stack = backofficeStack(
  "PouroverBackofficeUnconfigured",
  [
    { name: BACKOFFICE_OWNER_EMAIL, text: ownerEmail },
    { name: BACKOFFICE_ACCESS_ISSUER, text: "https://attacker.example" },
  ],
  "invalid",
);

const stack = beforeAll(deploy(Stack), { timeout: 300_000 });

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

const memberEmail = "member@example.test";

test(
  "without usable backoffice configuration, refuses the owner as unavailable while ordinary auth keeps working",
  Effect.gen(function* () {
    const { gateway, probe, keys, website } = yield* stack;
    const origin = { origin: gateway };

    yield* HttpClientRequest.get(`${keys}/__fixture`).pipe(send, ready);
    yield* ready(viaBinding(probe, "GET", "/__control"));
    yield* HttpClientRequest.get(`${gateway}/api/auth/get-session`).pipe(send, ready);
    yield* HttpClientRequest.get(`${website}/__fixture/keys`).pipe(send, ready);

    const k1 = yield* makeSigner("k1");
    yield* setKeys(keys, keySet(k1));

    const ownerCookie = yield* signUpAndIn(gateway, probe, ownerEmail, "superadmin");
    const ownerAssertion = yield* assertionFor(k1, ownerEmail);

    const signUp = yield* postJson(
      `${gateway}/api/auth/sign-up/email`,
      { email: memberEmail, password, name: "Member" },
      origin,
    );

    const unverifiedSignIn = yield* postJson(
      `${gateway}/api/auth/sign-in/email`,
      { email: memberEmail, password },
      origin,
    );

    const magicLinkRequest = yield* postJson(
      `${gateway}/api/auth/sign-in/magic-link`,
      { email: memberEmail, callbackURL: "/" },
      origin,
    );

    const isMagicLink = ({ kind, to }: { readonly kind: string; readonly to: string }) =>
      kind === "magic-link" && to === memberEmail;

    const mail = yield* sentMail(probe).pipe(
      Effect.repeat({ until: Array.some(isMagicLink), schedule: Schedule.spaced("200 millis"), times: 25 }),
    );

    const magicLink = Array.findLast(mail, isMagicLink);

    const magicUrl = new URL(
      Option.match(magicLink, { onNone: () => "http://missing.invalid/", onSome: ({ url }) => url }),
    );

    const verified = yield* send(
      HttpClientRequest.get(`${gateway}${magicUrl.pathname}${magicUrl.search}`).pipe(
        HttpClientRequest.setHeaders(origin),
      ),
    );

    const sessionOf = (cookie: string) =>
      send(
        HttpClientRequest.get(`${gateway}/api/auth/get-session`).pipe(HttpClientRequest.setHeader("cookie", cookie)),
      );

    const magicSession = yield* sessionOf(verified.cookie);
    const actor = yield* nativeCall(probe, "GetActor", { cookie: verified.cookie });
    const backoffice = yield* identity(probe, ownerAssertion, ownerCookie);

    const creation = yield* nativeCall(probe, "CreateEmployeeAccount", {
      accessAssertion: ownerAssertion,
      cookie: ownerCookie,
      name: "Unconfigured",
      email: "unconfigured@example.test",
    });

    const owner = { cookie: ownerCookie, "cf-access-jwt-assertion": ownerAssertion };
    const fromWebsite = { ...owner, origin: website, "content-type": "application/json" };

    const throughGateway = yield* Effect.all(
      {
        me: send(HttpClientRequest.get(`${website}/api/backoffice/me`).pipe(HttpClientRequest.setHeaders(owner))),
        create: postJson(
          `${website}/api/backoffice/employees`,
          { name: "Unconfigured", email: "unconfigured@example.test" },
          fromWebsite,
        ),
        login: postJson(`${website}/api/auth/sign-in/email`, { email: ownerEmail, password }, fromWebsite),
      },
      { concurrency: 1 },
    ).pipe(Effect.map(Record.map(({ status, text, cookie }) => `${status} ${text} ${cookie}`)));

    const creationLookups = yield* emailLookups(probe, "unconfigured@example.test");
    const creationRows = yield* storedAccounts(probe, "unconfigured@example.test");

    const revoke = yield* postJson(`${gateway}/api/auth/revoke-sessions`, {}, { ...origin, cookie: verified.cookie });
    const revokedSession = yield* sessionOf(verified.cookie);
    const ownerSession = yield* sessionOf(ownerCookie);
    const signOut = yield* postJson(`${gateway}/api/auth/sign-out`, {}, { ...origin, cookie: ownerCookie });
    const signedOutSession = yield* sessionOf(ownerCookie);

    expect({
      signUp: signUp.status,
      unverifiedSignIn: unverifiedSignIn.status,
      verificationMailed: Array.some(mail, ({ kind, to }) => kind === "verification" && to === memberEmail),
      magicLinkRequest: magicLinkRequest.status,
      magicLinkMailed: Option.isSome(magicLink),
      magicLinkRedirects: [verified.status, verified.location, String.includes("session_token")(verified.cookie)],
      magicSession: [magicSession.status, String.includes(memberEmail)(magicSession.text)],
      actor,
      backoffice,
      creation: [creation, creationLookups, creationRows],
      throughGateway,
      revoke: revoke.status,
      revokedSession: [revokedSession.status, revokedSession.text],
      ownerSession: [ownerSession.status, String.includes(ownerEmail)(ownerSession.text)],
      signOut: signOut.status,
      signedOutSession: [signedOutSession.status, signedOutSession.text],
    }).toStrictEqual({
      signUp: 200,
      unverifiedSignIn: 403,
      verificationMailed: true,
      magicLinkRequest: 200,
      magicLinkMailed: true,
      magicLinkRedirects: [302, `${gateway}/`, true],
      magicSession: [200, true],
      actor: "Success",
      backoffice: "BackofficeUnavailable",
      creation: ["BackofficeUnavailable", 0, []],
      throughGateway: {
        me: '503 {"_tag":"BackofficeUnavailable"} ',
        create: '503 {"_tag":"BackofficeUnavailable"} ',
        login: "503  ",
      },
      revoke: 200,
      revokedSession: [200, "null"],
      ownerSession: [200, true],
      signOut: 200,
      signedOutSession: [200, "null"],
    });
  }),
  { timeout: 120_000 },
);
