import * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Vitest";
import { assert } from "@effect/vitest";

import { MailRecords } from "@pourover/backend/auth/MailRecorder";
import { makeClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";
import type { StepFailure } from "@pourover/www-app/service/Onboarding";

import { providers } from "../src/providers.ts";
import { authTest, composeTestStack } from "./composeTestStack.ts";
import * as Scenario from "./Scenario.ts";

// Cloudflare KV accepts one write per second to the same key, and the recorder writes every link under the
// recipient's address: https://developers.cloudflare.com/kv/api/write-key-value-pairs/#limits-to-kv-writes-to-the-same-key
const kvSameKeyWriteInterval = "1 second";

const emailFor = (scenario: string, context: Scenario.ScenarioContext) =>
  `auth-${scenario}-${context.runId}@example.com`;

const decodeStatusBody = Schema.decodeUnknownOption(Schema.Struct({ status: Schema.Boolean }));

const decodeSuccessBody = Schema.decodeUnknownOption(Schema.Struct({ success: Schema.Boolean }));

const passwordSignUp = Effect.fn("passwordSignUp")(function* (context: Scenario.ScenarioContext) {
  const email = emailFor("password", context);
  const browser = yield* Scenario.openBrowser(context);

  const signedUp = yield* Scenario.signUp(browser, Scenario.passwordUser(email));
  const { token, user } = yield* Scenario.decodeBody(Scenario.SignedUp, "sign up", signedUp);
  const link = yield* Scenario.awaitRecordedLink(context, email, "verification", { callbackURL: "/" });
  const verified = yield* Scenario.openLink(browser, "open the verification link", link);
  const me = yield* Scenario.meAs(browser, "GET /api/me after verification");

  return {
    email,
    signedUp: {
      status: signedUp.status,
      setCookies: signedUp.setCookies,
      sessionTokenIssued: token !== null,
      email: user.email,
      role: user.role,
      emailVerified: user.emailVerified,
      userId: user.id,
    },
    link: Scenario.viewLink(link),
    verified: Scenario.signedInRedirect(verified),
    me,
  };
});

const unverifiedSignIn = Effect.fn("unverifiedSignIn")(function* (context: Scenario.ScenarioContext) {
  const email = emailFor("unverified", context);
  const browser = yield* Scenario.openBrowser(context);

  const signedUp = yield* Scenario.signUp(browser, Scenario.passwordUser(email));
  yield* Scenario.decodeBody(Scenario.SignedUp, "sign up", signedUp);
  yield* Scenario.awaitRecordedLink(context, email, "verification", { callbackURL: "/" });
  yield* Effect.sleep(kvSameKeyWriteInterval);

  const refused = yield* Scenario.signIn(browser, "sign in before verification", {
    email,
    password: Scenario.password,
    callbackURL: "/resent",
  });

  const resend = yield* Scenario.outcome(
    Effect.gen(function* () {
      const resent = yield* Scenario.awaitRecordedLink(context, email, "verification", { callbackURL: "/resent" });
      const verified = yield* Scenario.openLink(browser, "open the resent verification link", resent);

      return { resent: Scenario.viewLink(resent), verified: Scenario.signedInRedirect(verified) };
    }),
  );

  return { email, refused: { ...Scenario.authError(refused), setCookies: refused.setCookies }, resend };
});

const roleInjection = Effect.fn("roleInjection")(function* (context: Scenario.ScenarioContext) {
  const email = emailFor("role", context);
  const browser = yield* Scenario.openBrowser(context);

  const injected = yield* Scenario.signUp(browser, { ...Scenario.passwordUser(email), role: "superadmin" });

  const roleUpdate = yield* Scenario.outcome(
    Effect.gen(function* () {
      const { browser: signedIn, userId, ...verification } = yield* Scenario.signUpVerified(context, email);
      const updated = yield* signedIn.post("update the role", "/api/auth/update-user", { role: "superadmin" });
      const me = yield* Scenario.meAs(signedIn, "GET /api/me after the role update");

      return {
        userId,
        ...verification,
        updated: Scenario.authError(updated),
        me,
      };
    }),
  );

  return { email, injected: Scenario.authError(injected), roleUpdate };
});

const revocation = Effect.fn("revocation")(function* (context: Scenario.ScenarioContext) {
  const email = emailFor("revocation", context);
  const { browser: laptop, userId, ...verification } = yield* Scenario.signUpVerified(context, email);
  const phone = yield* Scenario.openBrowser(context);

  const phoneSignIn = yield* Scenario.signIn(phone, "sign in on the phone", { email, password: Scenario.password });
  const laptopBeforeRevoke = yield* Scenario.meAs(laptop, "GET /api/me on the laptop");
  const phoneBeforeRevoke = yield* Scenario.meAs(phone, "GET /api/me on the phone");
  const beforeRevoke = [laptopBeforeRevoke, phoneBeforeRevoke];
  const revoked = yield* laptop.post("revoke other sessions", "/api/auth/revoke-other-sessions", {});

  const laptopAfterRevoke = yield* Scenario.meAs(laptop, "GET /api/me on the laptop after revoking");
  const phoneAfterRevoke = yield* Scenario.meAs(phone, "GET /api/me on the phone after revoking");
  const afterRevoke = [laptopAfterRevoke, phoneAfterRevoke];

  const signedInCookies = yield* laptop.cookies;
  const signedOut = yield* laptop.post("sign out", "/api/auth/sign-out", {});
  const replay = yield* Scenario.openBrowser(context);

  yield* replay.replaceCookies(signedInCookies);

  const replayed = yield* Scenario.meAs(replay, "GET /api/me with the cookie from before sign-out");

  return {
    email,
    userId,
    ...verification,
    phoneSignIn: {
      status: phoneSignIn.status,
      sessionCookieSet: phoneSignIn.setCookies.includes(Scenario.sessionCookie),
    },
    beforeRevoke,
    revoked: { status: revoked.status, body: Option.getOrNull(decodeStatusBody(revoked.body)) },
    afterRevoke,
    signedOut: { status: signedOut.status, body: Option.getOrNull(decodeSuccessBody(signedOut.body)) },
    replayed,
  };
});

const magicLink = Effect.fn("magicLink")(function* (context: Scenario.ScenarioContext) {
  const email = emailFor("magic", context);
  const browser = yield* Scenario.openBrowser(context);

  const requested = yield* browser.post("request a magic link", "/api/auth/sign-in/magic-link", { email });

  const signedIn = yield* Scenario.outcome(
    Effect.gen(function* () {
      const link = yield* Scenario.awaitRecordedLink(context, email, "magic-link", { callbackURL: "/" });
      const verified = yield* Scenario.openLink(browser, "open the magic link", link);
      const session = yield* browser.get("GET /api/auth/get-session", "/api/auth/get-session");
      const me = yield* Scenario.meAs(browser, "GET /api/me after the magic link");

      return {
        link: Scenario.viewLink(link),
        verified: Scenario.signedInRedirect(verified),
        session: {
          status: session.status,
          user: Function.pipe(
            session.body,
            Scenario.decodeSessionUser,
            Option.map((decoded) => decoded.user),
            Option.getOrNull,
          ),
        },
        me,
      };
    }),
  );

  return {
    email,
    requested: { status: requested.status, body: Option.getOrNull(decodeStatusBody(requested.body)) },
    signedIn,
  };
});

const surfaces = Effect.fn("surfaces")(function* (context: Scenario.ScenarioContext, authUrl: string | undefined) {
  const anonymous = yield* Scenario.openBrowser(context);

  const unrouted = yield* Effect.forEach(
    ["/unknown", "/api/authx", "/rpc"],
    (path) => anonymous.get(`GET ${path}`, path).pipe(Effect.map((response) => ({ path, status: response.status }))),
    { concurrency: 1 },
  );

  const me = yield* Scenario.meAs(anonymous, "GET /api/me without a session");

  return { me, unrouted, authUrl: authUrl ?? null };
});

const appLanding = "/onboarding";

const ada = { displayName: "Ada", countryCode: "MT" } as const;

const foreignOrigin = "https://attacker.example";

const pageTitle = (page: Scenario.Observed) =>
  Function.pipe(
    page.body,
    Schema.decodeUnknownOption(Schema.String),
    Option.flatMap((html) => Option.fromNullishOr(/<title>([^<]*)<\/title>/u.exec(html)?.[1])),
    Option.getOrNull,
  );

const appPasswordSignUp = Effect.fn("appPasswordSignUp")(function* (context: Scenario.ScenarioContext) {
  const email = emailFor("app-password", context);
  const { browser, userId, link, verified } = yield* Scenario.signUpVerified(context, email, appLanding);
  const jar = yield* browser.cookies;

  const maybeCookie = Function.pipe(
    jar,
    Array.findFirst((entry) => entry.name === Scenario.sessionCookie),
    Option.map((entry) => ({
      domain: entry.options?.hostOnly === true ? null : (entry.options?.domain ?? null),
      path: entry.options?.path ?? null,
      httpOnly: entry.options?.httpOnly ?? false,
      secure: entry.options?.secure ?? false,
      sameSite: entry.options?.sameSite ?? null,
    })),
  );

  const landing = yield* browser.get("open the onboarding page", appLanding);
  const me = yield* Scenario.meAs(browser, "GET /api/me through the app");

  const foreignSignOut = yield* browser.postFrom(
    foreignOrigin,
    "sign out with a foreign Origin",
    "/api/auth/sign-out",
    {},
  );

  const meAfterForeign = yield* Scenario.meAs(browser, "GET /api/me after the foreign sign-out");
  const signedOut = yield* browser.post("sign out through the app", "/api/auth/sign-out", {});
  const meAfterSignOut = yield* Scenario.meAs(browser, "GET /api/me after signing out");

  return {
    userId,
    link,
    verified,
    cookie: Option.getOrNull(maybeCookie),
    landing: { status: landing.status, title: pageTitle(landing) },
    me,
    foreignSignOut: Scenario.authError(foreignSignOut),
    meAfterForeign,
    signedOut: { status: signedOut.status, body: Option.getOrNull(decodeSuccessBody(signedOut.body)) },
    meAfterSignOut,
  };
});

const appCredentials = Effect.fn("appCredentials")(function* (context: Scenario.ScenarioContext) {
  const email = emailFor("app-credentials", context);
  const browser = yield* Scenario.openBrowser(context);

  const signedUp = yield* Scenario.signUp(browser, { ...Scenario.passwordUser(email), callbackURL: appLanding });
  yield* Scenario.decodeBody(Scenario.SignedUp, "sign up", signedUp);

  const wrongPassword = yield* Scenario.signIn(browser, "sign in with a wrong password", {
    email,
    password: `${Scenario.password}-wrong`,
    callbackURL: appLanding,
  });

  const unverified = yield* Scenario.signIn(browser, "sign in before verification", {
    email,
    password: Scenario.password,
    callbackURL: appLanding,
  });

  return {
    wrongPassword: { ...Scenario.authError(wrongPassword), setCookies: wrongPassword.setCookies },
    unverified: { ...Scenario.authError(unverified), setCookies: unverified.setCookies },
  };
});

const appMagicLink = Effect.fn("appMagicLink")(function* (context: Scenario.ScenarioContext) {
  const email = emailFor("app-magic", context);
  const browser = yield* Scenario.openBrowser(context);

  const requested = yield* browser.post("request a magic link", "/api/auth/sign-in/magic-link", {
    email,
    callbackURL: appLanding,
  });

  const link = yield* Scenario.awaitRecordedLink(context, email, "magic-link", { callbackURL: appLanding });
  const verified = yield* Scenario.openLink(browser, "open the magic link", link);
  const session = yield* browser.get("GET /api/auth/get-session", "/api/auth/get-session");
  const me = yield* Scenario.meAs(browser, "GET /api/me after the magic link");

  return {
    email,
    requested: { status: requested.status, body: Option.getOrNull(decodeStatusBody(requested.body)) },
    link: Scenario.viewLink(link),
    verified: Scenario.signedInRedirect(verified),
    sessionUser: Function.pipe(
      session.body,
      Scenario.decodeSessionUser,
      Option.map((decoded) => decoded.user),
      Option.getOrNull,
    ),
    me,
  };
});

const appStep = <A, E extends StepFailure>(
  context: Scenario.ScenarioContext,
  action: { readonly step: string; readonly effect: Effect.Effect<A, E> },
) =>
  Ref.set(context.currentStep, action.step).pipe(
    Effect.andThen(action.effect),
    Effect.mapError((error) =>
      Scenario.ScenarioStepFailed.make({
        step: action.step,
        status: null,
        guidance:
          `The www-app Onboarding service failed with ${error._tag}. It speaks Effect RPC over a WebSocket to ` +
          "/api/onboarding/client on the app origin, which the www-app Worker forwards to the gateway and the gateway " +
          "to the Onboarding Worker. OnboardingUnavailable means that socket failed; search the www-app, gateway and " +
          "Onboarding Worker logs for this request.",
      }),
    ),
  );

const completionBudget = "60 seconds";

const appOnboarding = Effect.fn("appOnboarding")(function* (context: Scenario.ScenarioContext) {
  const email = emailFor("app-onboarding", context);
  const { browser, userId } = yield* Scenario.signUpVerified(context, email, appLanding);
  const onboarding = yield* Scenario.openAppOnboarding(browser);
  const target = UserId.make(userId);
  const watched = yield* Scenario.watchProgress(context, onboarding.watch(target));

  yield* watched.reached("watch the workflow through the app", ["not-started", ["profile"]], "30 seconds");

  const started = yield* appStep(context, {
    step: "start onboarding through the app",
    effect: onboarding.start({ userId: target }),
  });

  yield* watched.reached("watch the start", ["in-progress", ["profile"]], "30 seconds");

  const savedId = yield* makeClientCommandId(target);

  const saved = yield* appStep(context, {
    step: "save the profile through the app",
    effect: onboarding.saveProfile({ userId: target, profile: ada, commandId: savedId }),
  });

  yield* watched.reached("watch the saved profile", ["in-progress", ["profile", "terms"]], "30 seconds");

  const acceptedId = yield* makeClientCommandId(target);

  const accepted = yield* appStep(context, {
    step: "accept the terms through the app",
    effect: onboarding.acceptTerms({ userId: target, commandId: acceptedId }),
  });

  yield* watched.reached("watch the accepted terms", ["in-progress", ["profile", "submit"]], "30 seconds");

  const submittedId = yield* makeClientCommandId(target);

  const submitted = yield* appStep(context, {
    step: "submit through the app",
    effect: onboarding.submit({ userId: target, commandId: submittedId }),
  });

  const transitions = yield* watched.reached(
    "watch the account write complete the workflow",
    ["completed", []],
    completionBudget,
  );

  const frames = yield* watched.raw;
  const me = yield* Scenario.meAs(browser, "GET /api/me through the app after completing");

  return {
    userId,
    replies: Array.map([started, saved, accepted, submitted], Scenario.progressSummary),
    transitions,
    frames,
    me,
  };
}, Effect.scoped);

const runScenarios = (runs: {
  readonly run: Scenario.RunContext;
  readonly appRun: Scenario.RunContext;
  readonly authUrl: string | undefined;
}) =>
  Effect.all(
    {
      passwordSignUp: Scenario.runScenario(runs.run, passwordSignUp),
      unverifiedSignIn: Scenario.runScenario(runs.run, unverifiedSignIn),
      roleInjection: Scenario.runScenario(runs.run, roleInjection),
      revocation: Scenario.runScenario(runs.run, revocation),
      magicLink: Scenario.runScenario(runs.run, magicLink),
      surfaces: Scenario.runScenario(runs.run, (context) => surfaces(context, runs.authUrl)),
      appPasswordSignUp: Scenario.runScenario(runs.appRun, appPasswordSignUp),
      appCredentials: Scenario.runScenario(runs.appRun, appCredentials),
      appMagicLink: Scenario.runScenario(runs.appRun, appMagicLink),
      appOnboarding: Scenario.runScenario(runs.appRun, appOnboarding),
    },
    { concurrency: "unbounded" },
  ).pipe(
    Effect.withTracerEnabled(false),
    Effect.provideService(Logger.CurrentLoggers, new Set([Logger.defaultLogger])),
  );

const AuthScenarios = Alchemy.Action(
  "AuthScenarios",
  Effect.gen(function* () {
    const records = yield* Cloudflare.KV.ReadNamespace(MailRecords);
    const httpClient = yield* HttpClient.HttpClient;

    return Effect.fnUntraced(
      function* (input: {
        readonly apiUrl: string | undefined;
        readonly appUrl: string;
        readonly authUrl: string | undefined;
        readonly deployedWorkers: Readonly<Record<"api" | "auth" | "onboarding", string>>;
        readonly runId: string;
      }) {
        if (input.apiUrl === undefined) {
          return yield* Scenario.GatewayWithoutUrl.make({
            message:
              "The test stack deployed the gateway Worker without a URL, so no scenario can send requests. " +
              "Check that apps/backend/src/api/worker.ts keeps the workers.dev URL enabled.",
          });
        }

        const origin = new URL(input.apiUrl).origin;

        const appOrigin = new URL(input.appUrl).origin;

        const outcomes = yield* runScenarios({
          run: { origin, runId: input.runId, records },
          appRun: { origin: appOrigin, runId: input.runId, records },
          authUrl: input.authUrl,
        });

        return { origin, appOrigin, outcomes };
      },
      // oxlint-disable-next-line anti-slop/no-reprovide-ambient-service -- Alchemy Action init capture: the init yields HttpClient once, and Alchemy stores the returned runner and runs it later at apply time (registerAction in alchemy/src/Action.ts), outside the services provided around this init
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the Action init is a deploy-time entry point; Alchemy documents providing ReadNamespaceLocal on the init so the reader uses the deploying profile's credentials.
  }).pipe(Effect.provide(Cloudflare.KV.ReadNamespaceLocal)),
);

const Stack = Alchemy.Stack(
  authTest.name,
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const { auth, onboarding, api, app } = yield* composeTestStack();
    const secureRandom = yield* SecureRandom.SecureRandom;
    const runId = yield* secureRandom.uuidV4();

    const scenarios = yield* AuthScenarios({
      apiUrl: api.url,
      appUrl: app.url.as<string>(),
      authUrl: auth.url,
      // An Action waits only for the Workers its input names, and the gateway deploys against the auth Worker's
      // placeholder script.
      deployedWorkers: { api: api.workerName, auth: auth.workerName, onboarding: onboarding.workerName },
      runId,
    });

    return { scenarios };
  }),
);

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Cloudflare.state(),
  stage: authTest.stage,
});

const stackHookTimeout = { timeout: 1_800_000 };

const observationTimeout = { timeout: 10_000 };

const stack = beforeAll(deploy(Stack), stackHookTimeout);

afterAll(Scenario.destroyUnlessKept(destroy(Stack)), stackHookTimeout);

const scenarios = Effect.map(stack, (outputs) => outputs.scenarios);

const gatewayLink = (link: Scenario.LinkView, expected: { readonly origin: string; readonly pathname: string }) =>
  assert.deepStrictEqual(
    { origin: link.origin, pathname: link.pathname },
    expected,
    `${Scenario.describeLink(link)} does not open ${expected.pathname} on the gateway. ` +
      "The auth Worker builds links on the host the request came through when authBaseUrl allows it " +
      "(apps/backend/src/auth/authBaseUrl.ts), from PUBLIC_APP_URL and PUBLIC_API_URL, which composeAuth binds " +
      "(apps/infra/src/composeAuth.ts). A different origin means the gateway's host is missing from those bindings; " +
      "a different path means Better Auth's basePath changed in packages/auth/src/AuthOptions.ts.",
  );

const notSignedInByRedirect = (link: Scenario.LinkView) =>
  `Opening ${Scenario.describeLink(link)} did not answer with a 302 that sets ${Scenario.sessionCookie}. ` +
  "Better Auth signs the user in on that redirect, so a 200, another Location, or a missing cookie means the " +
  "gateway followed or rewrote the auth Worker's response. Check that apps/backend/src/api/AuthRoutes.ts hands the " +
  "auth Worker the original request and returns its response unchanged.";

const notTheClient =
  "GET /api/me did not return this user as a client. A 401 means the auth Worker found no session for the cookie. " +
  "A 503 means the gateway could not reach the auth Worker's call method over its service binding. " +
  "Another role means the stored role is wrong. Check the gateway and auth Worker logs for the /api/me request.";

const verifiedThroughLink = (
  origin: string,
  result: { readonly link: Scenario.LinkView; readonly verified: unknown },
) => {
  gatewayLink(result.link, { origin, pathname: "/api/auth/verify-email" });
  assert.deepStrictEqual(
    result.verified,
    { status: 302, location: "/", sessionCookieSet: true },
    notSignedInByRedirect(result.link),
  );
};

test(
  "a password sign-up is verified through the recorded link, which signs the user in as a client",
  Effect.gen(function* () {
    const { origin, outcomes } = yield* scenarios;
    const { email, signedUp, link, verified, me } = Scenario.observed("passwordSignUp", outcomes.passwordSignUp);

    assert.deepStrictEqual(
      {
        status: signedUp.status,
        setCookies: signedUp.setCookies,
        sessionTokenIssued: signedUp.sessionTokenIssued,
        email: signedUp.email,
        role: signedUp.role,
      },
      { status: 200, setCookies: [], sessionTokenIssued: false, email, role: "client" },
    );
    assert.isFalse(signedUp.emailVerified);
    verifiedThroughLink(origin, { link, verified });
    assert.deepStrictEqual(
      me,
      { status: 200, body: { userId: signedUp.userId, role: "client", status: "created" } },
      notTheClient,
    );
  }),
  observationTimeout,
);

test(
  "a password sign-in before verification is refused and records a fresh verification link",
  Effect.gen(function* () {
    const { origin, outcomes } = yield* scenarios;
    const { refused, resend } = Scenario.observed("unverifiedSignIn", outcomes.unverifiedSignIn);

    assert.deepStrictEqual(
      refused,
      { status: 403, error: { code: "EMAIL_NOT_VERIFIED", message: "Email not verified" }, setCookies: [] },
      "A password sign-in before verification was not refused with EMAIL_NOT_VERIFIED. Check that " +
        "emailAndPassword.requireEmailVerification is still true in packages/auth/src/AuthOptions.ts.",
    );

    const { resent, verified } = Scenario.observed(
      "unverifiedSignIn",
      resend,
      "Better Auth refused the sign-in, so it should have sent a fresh verification link. Check first that " +
        "emailVerification.sendOnSignIn is still true in packages/auth/src/AuthOptions.ts. ",
    );

    gatewayLink(resent, { origin, pathname: "/api/auth/verify-email" });
    assert.deepStrictEqual(
      verified,
      { status: 302, location: "/resent", sessionCookieSet: true },
      notSignedInByRedirect(resent),
    );
  }),
  observationTimeout,
);

test(
  "sign-up and profile updates cannot set the application role",
  Effect.gen(function* () {
    const { origin, outcomes } = yield* scenarios;
    const { injected, roleUpdate } = Scenario.observed("roleInjection", outcomes.roleInjection);

    assert.deepStrictEqual(
      injected,
      { status: 400, error: { code: "FIELD_NOT_ALLOWED", message: "role is not allowed to be set" } },
      'A sign-up that sent role: "superadmin" was not refused with FIELD_NOT_ALLOWED, so the role can be set at ' +
        "sign-up. Better Auth refuses it only while the admin plugin declares role with input: false; check that " +
        "packages/auth/src/AuthOptions.ts still registers admin() and adds no user field named role.",
    );

    const scenario = Scenario.observed(
      "roleInjection",
      roleUpdate,
      "Better Auth refused the role at sign-up, so the same email should then have signed up and verified as a client. ",
    );

    verifiedThroughLink(origin, scenario);
    assert.deepStrictEqual(scenario.updated, {
      status: 400,
      error: { code: "FIELD_NOT_ALLOWED", message: "role is not allowed to be set" },
    });
    assert.deepStrictEqual(
      scenario.me,
      { status: 200, body: { userId: scenario.userId, role: "client", status: "created" } },
      notTheClient,
    );
  }),
  observationTimeout,
);

test(
  "revoking other sessions and signing out end those sessions for GET /api/me",
  Effect.gen(function* () {
    const { origin, outcomes } = yield* scenarios;
    const scenario = Scenario.observed("revocation", outcomes.revocation);
    const client = { status: 200, body: { userId: scenario.userId, role: "client", status: "created" } };

    verifiedThroughLink(origin, scenario);
    assert.deepStrictEqual(scenario.phoneSignIn, { status: 200, sessionCookieSet: true });
    assert.deepStrictEqual(scenario.beforeRevoke, [client, client], notTheClient);
    assert.deepStrictEqual(scenario.revoked, { status: 200, body: { status: true } });
    assert.deepStrictEqual(
      scenario.afterRevoke,
      [client, Scenario.unauthorized],
      "After revoke-other-sessions only the laptop's session may still reach GET /api/me. " +
        "If the phone still gets 200, the gateway or auth Worker is answering from something other than the session " +
        "rows in Postgres, such as Better Auth's cookie cache, which loadActor must bypass.",
    );
    assert.deepStrictEqual(scenario.signedOut, { status: 200, body: { success: true } });
    assert.deepStrictEqual(
      scenario.replayed,
      Scenario.unauthorized,
      "The session cookie from before sign-out still reaches GET /api/me, so sign-out did not delete the session row.",
    );
  }),
  observationTimeout,
);

test(
  "a magic link for a new email signs that user in as a client",
  Effect.gen(function* () {
    const { origin, outcomes } = yield* scenarios;
    const { email, requested, signedIn } = Scenario.observed("magicLink", outcomes.magicLink);

    assert.deepStrictEqual(
      requested,
      { status: 200, body: { status: true } },
      "Requesting a magic link did not answer { status: true }. Search the auth Worker's logs for the " +
        "POST /api/auth/sign-in/magic-link request, and check the magicLink plugin in packages/auth/src/AuthOptions.ts.",
    );

    const { link, verified, session, me } = Scenario.observed("magicLink", signedIn);

    gatewayLink(link, { origin, pathname: "/api/auth/magic-link/verify" });
    assert.deepStrictEqual(
      verified,
      { status: 302, location: `${origin}/`, sessionCookieSet: true },
      notSignedInByRedirect(link),
    );
    assert.strictEqual(session.status, 200, "GET /api/auth/get-session failed right after the magic link signed in.");
    assert.isNotNull(session.user, "GET /api/auth/get-session found no session right after the magic link signed in.");
    assert.strictEqual(
      session.user.email,
      email,
      "The magic link signed in a different user from the one it was requested for. " +
        "Better Auth's magic-link plugin creates the user for the requested email and signs that user in.",
    );
    assert.deepStrictEqual(
      me,
      { status: 200, body: { userId: session.user.id, role: "client", status: "created" } },
      notTheClient,
    );
  }),
  observationTimeout,
);

test(
  "the gateway answers 401 without a session and 404 outside its routes, and the auth Worker has no URL",
  Effect.gen(function* () {
    const { outcomes } = yield* scenarios;
    const { me, unrouted, authUrl } = Scenario.observed("surfaces", outcomes.surfaces);

    assert.deepStrictEqual(me, Scenario.unauthorized);
    assert.deepStrictEqual(unrouted, [
      { path: "/unknown", status: 404 },
      { path: "/api/authx", status: 404 },
      { path: "/rpc", status: 404 },
    ]);
    assert.strictEqual(
      authUrl,
      null,
      "The auth Worker has a public URL. It must be reachable only through the gateway's service binding; " +
        "check that apps/backend/src/auth/worker.ts still sets workersDev: false and declares no domain or routes.",
    );
  }),
  observationTimeout,
);

const appLink = (link: Scenario.LinkView, expected: { readonly appOrigin: string; readonly pathname: string }) =>
  assert.deepStrictEqual(
    { origin: link.origin, pathname: link.pathname, callbackURL: link.callbackURL },
    { origin: expected.appOrigin, pathname: expected.pathname, callbackURL: appLanding },
    `${Scenario.describeLink(link)} does not open ${expected.pathname} on the app host. The www-app Worker forwards /api/* to the ` +
      "gateway with the browser's host, and the auth Worker builds links on that host because authBaseUrl allows " +
      "PUBLIC_APP_URL (apps/backend/src/auth/authBaseUrl.ts, bound in apps/infra/src/composeAuth.ts).",
  );

test(
  "through the app origin, the verification link lands on the app signed in with a first-party cookie, and Better Auth checks the Origin",
  Effect.gen(function* () {
    const { appOrigin, outcomes } = yield* scenarios;
    const scenario = Scenario.observed("appPasswordSignUp", outcomes.appPasswordSignUp);
    const client = { status: 200, body: { userId: scenario.userId, role: "client", status: "created" } };

    appLink(scenario.link, { appOrigin, pathname: "/api/auth/verify-email" });
    assert.deepStrictEqual(
      scenario.verified,
      { status: 302, location: appLanding, sessionCookieSet: true },
      notSignedInByRedirect(scenario.link),
    );
    assert.deepStrictEqual(
      scenario.cookie,
      { domain: null, path: "/", httpOnly: true, secure: true, sameSite: "lax" },
      `${Scenario.sessionCookie} is not a host-only cookie of the app origin. Better Auth sets a Domain only with ` +
        "crossSubdomainCookies, which packages/auth/src/AuthOptions.ts leaves off.",
    );
    assert.deepStrictEqual(
      scenario.landing,
      { status: 200, title: "Pourover" },
      `GET ${appLanding} on the app did not serve the app page. The www-app Website serves its assets with ` +
        "single-page-application fallback (apps/www-app/binding.ts).",
    );
    assert.deepStrictEqual(scenario.me, client, notTheClient);
    assert.deepStrictEqual(
      scenario.foreignSignOut,
      { status: 403, error: { code: "INVALID_ORIGIN", message: "Invalid origin" } },
      "A signed-in POST with a foreign Origin was not refused, so the app's accepted Origin below proves nothing. " +
        "Better Auth checks Origin on every cookie-carrying POST against its trusted origins.",
    );
    assert.deepStrictEqual(scenario.meAfterForeign, client, "The refused foreign sign-out ended the session.");
    assert.deepStrictEqual(
      scenario.signedOut,
      { status: 200, body: { success: true } },
      "Better Auth refused the app's own Origin on sign-out. The app host must be among its trusted origins.",
    );
    assert.deepStrictEqual(scenario.meAfterSignOut, Scenario.unauthorized);
  }),
  observationTimeout,
);

test(
  "through the app origin, a wrong password and an unverified account are refused without a cookie",
  Effect.gen(function* () {
    const { outcomes } = yield* scenarios;
    const scenario = Scenario.observed("appCredentials", outcomes.appCredentials);

    assert.deepStrictEqual(scenario, {
      wrongPassword: {
        status: 401,
        error: { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" },
        setCookies: [],
      },
      unverified: { status: 403, error: { code: "EMAIL_NOT_VERIFIED", message: "Email not verified" }, setCookies: [] },
    });
  }),
  observationTimeout,
);

test(
  "through the app origin, a magic link opens on the app and signs the user in as a client",
  Effect.gen(function* () {
    const { appOrigin, outcomes } = yield* scenarios;
    const scenario = Scenario.observed("appMagicLink", outcomes.appMagicLink);

    assert.deepStrictEqual(scenario.requested, { status: 200, body: { status: true } });
    appLink(scenario.link, { appOrigin, pathname: "/api/auth/magic-link/verify" });
    assert.deepStrictEqual(
      scenario.verified,
      { status: 302, location: `${appOrigin}${appLanding}`, sessionCookieSet: true },
      notSignedInByRedirect(scenario.link),
    );
    assert.isNotNull(scenario.sessionUser, "GET /api/auth/get-session through the app found no session.");
    assert.strictEqual(scenario.sessionUser.email, scenario.email);
    assert.deepStrictEqual(
      scenario.me,
      { status: 200, body: { userId: scenario.sessionUser.id, role: "client", status: "created" } },
      notTheClient,
    );
  }),
  observationTimeout,
);

test(
  "through the app origin, a live read follows onboarding to Completed by the real account write, and /api/me turns onboarded",
  Effect.gen(function* () {
    const { outcomes } = yield* scenarios;
    const scenario = Scenario.observed("appOnboarding", outcomes.appOnboarding);

    assert.deepStrictEqual(scenario.replies, [
      ["in-progress", ["profile"]],
      ["in-progress", ["profile", "terms"]],
      ["in-progress", ["profile", "submit"]],
      ["finishing", ["submit"]],
    ]);

    const rawFrames = yield* Function.pipe(
      scenario.frames,
      Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown)),
      Effect.orDie,
    );

    assert.deepStrictEqual(
      scenario.transitions,
      [
        ["not-started", ["profile"]],
        ["in-progress", ["profile"]],
        ["in-progress", ["profile", "terms"]],
        ["in-progress", ["profile", "submit"]],
        ["finishing", ["submit"]],
        ["completed", []],
      ],
      "The live read did not move through each state in order, ending in completed. A ReminderDue repeats the " +
        "current state, so equal frames in a row count once. The AccountWrite policy completes the workflow only " +
        `after MarkOnboarded succeeds on the auth Worker. The raw frames: ${rawFrames}.`,
    );
    assert.deepStrictEqual(
      scenario.me,
      { status: 200, body: { userId: scenario.userId, role: "client", status: "onboarded" } },
      "GET /api/me does not show onboarded after the live read saw completed.",
    );
  }),
  observationTimeout,
);
