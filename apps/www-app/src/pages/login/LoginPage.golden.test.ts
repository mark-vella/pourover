/// <reference types="vite/client" />
// Transitional: holds the Effect UI login page to the Foldkit app's recorded markup; the migration's last unit deletes it.
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Record from "effect/Record";
import * as String from "effect/String";
import { describe, expect } from "vitest";

import * as BrowserCase from "@effect/ui/html/testing/BrowserCase";
import * as Router from "@effect/ui/Router";
import * as Case from "@effect/ui/testing/Case";
import { it } from "@effect/vitest";

import { Invalid, NotValidated, Valid, Validating } from "@pourover/ui-www/Field";

import { redactPassword } from "../../domain/Password.ts";
import { redactResetToken } from "../../domain/ResetToken.ts";
import { ApplicationRoute, LoginPageRoute } from "../../routes.ts";
import { AuthSession } from "../../service/AuthSession.ts";
import { goldenPage, loggedOutPageSlot } from "../../testing/goldenPage.ts";
import { normalizeHtml } from "../../testing/normalizeHtml.ts";
import { LoginPage } from "./LoginPage.ts";
import { AuthProblem, type LoginPageModel, Mode, Submission, initModel } from "./model.ts";

const goldenFiles = Record.mapKeys(
  import.meta.glob<string>("../../testing/golden/*.html", { query: "?raw", import: "default", eager: true }),
  (path) => Function.pipe(path, String.replace("../../testing/golden/", ""), String.replace(".html", "")),
);

const email = "sam@example.com";

const login = (fields: Partial<LoginPageModel>): LoginPageModel => ({ ...initModel(), ...fields });

const typedEmail = Valid({ value: email });

const typedPassword = Valid({ value: redactPassword("correct horse") });

const signIn = (submission: Submission): LoginPageModel =>
  login({ email: typedEmail, password: typedPassword, submission });

const signUp = (submission: Submission): LoginPageModel =>
  login({ mode: Mode.SignUp(), name: Valid({ value: "Sam" }), email: typedEmail, password: typedPassword, submission });

const requestReset = (submission: Submission): LoginPageModel =>
  login({ mode: Mode.RequestReset(), email: typedEmail, submission });

const chooseNewPassword = (submission: Submission): LoginPageModel =>
  login({
    mode: Mode.ChooseNewPassword({ token: redactResetToken("FreshTokenFromTheMail00") }),
    password: Valid({ value: redactPassword("a fresh browser password") }),
    submission,
  });

const failed = (problem: AuthProblem) => Submission.Failed({ problem });

const atLogin = LoginPageRoute.Login();

const atReset = LoginPageRoute.ResetPassword();

/** Every login state of `src/golden.test.ts`, with the route the Foldkit app showed it at. */
const states: ReadonlyArray<readonly [name: string, route: LoginPageRoute, model: LoginPageModel]> = [
  // Sign in
  ["login", atLogin, initModel()],
  ["password-login", atLogin, initModel()],
  ["login-filled", atLogin, signIn(Submission.Idle())],
  [
    "login-invalid",
    atLogin,
    login({ email: Invalid({ value: "sam", errors: ["Invalid email address"] }), password: typedPassword }),
  ],
  ["login-validating", atLogin, login({ email: Validating({ value: email }), password: typedPassword })],
  ["login-submitting", atLogin, signIn(Submission.Submitting())],
  ["login-refused", atLogin, signIn(failed(AuthProblem.InvalidCredentials()))],
  ["login-email-not-verified", atLogin, signIn(failed(AuthProblem.EmailNotVerified()))],
  ["login-unavailable", atLogin, signIn(failed(AuthProblem.Unavailable()))],
  ["login-too-many", atLogin, signIn(failed(AuthProblem.TooManyRequests()))],
  ["login-magic-link-sent", atLogin, signIn(Submission.SentMagicLink({ email }))],
  ["reset-done", atLogin, login({ submission: Submission.PasswordReset() })],

  // Sign up
  ["sign-up", atLogin, login({ mode: Mode.SignUp() })],
  ["sign-up-submitting", atLogin, signUp(Submission.Submitting())],
  ["sign-up-rejected", atLogin, signUp(failed(AuthProblem.SignUpRejected()))],
  ["sign-up-sent", atLogin, signUp(Submission.SentVerification({ email }))],

  // Password reset
  ["reset-request-empty", atReset, login({ mode: Mode.RequestReset() })],
  ["reset-request", atReset, requestReset(Submission.Idle())],
  ["reset-sending", atReset, requestReset(Submission.Submitting())],
  ["reset-sent", atReset, requestReset(Submission.SentPasswordReset({ email }))],
  [
    "reset-link-expired",
    atReset,
    login({ mode: Mode.RequestReset(), submission: failed(AuthProblem.ResetLinkInvalid()) }),
  ],
  ["reset-too-many", atReset, requestReset(failed(AuthProblem.TooManyRequests()))],
  ["reset-new-password", atReset, chooseNewPassword(Submission.Idle())],
  [
    "reset-new-password-empty",
    atReset,
    login({
      mode: Mode.ChooseNewPassword({ token: redactResetToken("FreshTokenFromTheMail00") }),
      password: NotValidated({ value: redactPassword("") }),
    }),
  ],
  ["reset-saving", atReset, chooseNewPassword(Submission.Submitting())],
  ["reset-password-rejected", atReset, chooseNewPassword(failed(AuthProblem.PasswordRejected()))],
];

// A state starts from its Model, so no Command runs and nothing reaches the session.
const noSession = Layer.mock(AuthSession, {});

const pageRoot = Effect.acquireRelease(
  Effect.sync(() => {
    const container = document.createElement("div");
    document.body.append(container);

    return container;
  }),
  (container) => Effect.sync(() => container.remove()),
);

/** Mounts the page at `model`, with the Router at `route`, and prints the normalized markup of the page's root. */
const renderedPage = Effect.fnUntraced(function* (route: LoginPageRoute, model: LoginPageModel) {
  const container = yield* pageRoot;

  const router = Router.memory({ routes: ApplicationRoute, url: ApplicationRoute.print(route) });

  const { golden } = Case.make(LoginPage, {
    golden: { props: { initialRoute: route }, model, layer: Layer.merge(noSession, router) },
  });

  yield* BrowserCase.mount(golden, container);

  const page = yield* Effect.fromNullishOr(container.firstElementChild);

  return normalizeHtml(page);
}, Effect.scoped);

describe("golden markup of the login page", () => {
  it.effect.each(states)("%s renders the page the Foldkit app recorded", ([name, route, model]) =>
    Effect.gen(function* () {
      const file = yield* Effect.fromNullishOr(goldenFiles[name]);
      const recorded = yield* goldenPage(file, loggedOutPageSlot);
      const rendered = yield* renderedPage(route, model);

      expect(rendered).toBe(recorded);
    }),
  );
});
