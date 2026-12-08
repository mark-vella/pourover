import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { describe, expect } from "vitest";

import * as HtmlCommand from "@effect/ui/html/HtmlCommand";
import * as HtmlLocator from "@effect/ui/html/testing/HtmlLocator";
import * as HtmlPlay from "@effect/ui/html/testing/HtmlPlay";
import * as HtmlScene from "@effect/ui/html/testing/HtmlScene";
import * as Router from "@effect/ui/Router";
import * as Locator from "@effect/ui/testing/Locator";
import * as TestHost from "@effect/ui/testing/TestHost";
import * as UiStruct from "@effect/ui/UiStruct";
import { it } from "@effect/vitest";

import { Valid } from "@pourover/ui-www/Field";

import { redactPassword } from "../../domain/Password.ts";
import { redactResetToken } from "../../domain/ResetToken.ts";
import { ApplicationRoute, LoginPageRoute } from "../../routes.ts";
import { AuthSession, InvalidCredentials, PasswordRejected } from "../../service/AuthSession.ts";
import { EmailField, PasswordField, RequestPasswordReset, ResetPassword, SendMagicLink, SignIn } from "./command.ts";
import { LoginPage, LoginPageNoDeps } from "./LoginPage.ts";
import { LoginPageMessage } from "./message.ts";
import { AuthProblem, Mode, Submission, initModel } from "./model.ts";

const { label, role } = HtmlLocator;

const scene = HtmlScene.make(LoginPageNoDeps, { initialRoute: LoginPageRoute.Login() });

const landedWith = (token: string) =>
  HtmlScene.make(LoginPageNoDeps, {
    initialRoute: LoginPageRoute.ResetPassword({ search: { token: [redactResetToken(token)] } }),
  });

const focused = (ref: typeof EmailField) => HtmlCommand.Focus.make({ ref });

const validSignIn = UiStruct.evolve(initModel(), {
  email: Valid({ value: "sam@example.com" }),
  password: Valid({ value: redactPassword("correct horse") }),
});

const signInButton = role("button", { name: "Sign In" });

// `@pourover/ui-www`'s Button marks a disabled button with `aria-disabled`, as the app's buttons did before Effect UI;
// `toBeDisabled` reads only the `disabled` attribute and a disabled fieldset.
const ariaDisabled = "aria-disabled";

describe("login view", () => {
  it.effect("renders the sign-in form with its submit button disabled until the fields are valid", () =>
    Effect.gen(function* () {
      const s = yield* scene;

      s.expect(role("heading", { name: "Sign In" }))
        .toExist()
        .expect(signInButton)
        .toHaveAttribute(ariaDisabled, "true")
        .type(label("Email"), "sam@example.com")
        .type(label("Password"), "correct horse")
        .expect(signInButton)
        .toHaveAttribute(ariaDisabled, false);
    }),
  );

  it.effect.each<readonly [AuthProblem, string]>([
    [AuthProblem.InvalidCredentials(), "Invalid email or password"],
    [AuthProblem.EmailNotVerified(), "Verify your email first. We sent you a new link."],
    [AuthProblem.Unavailable(), "Sign-in is unavailable right now. Try again in a moment."],
  ])("shows %o as %s", ([problem, shown]) =>
    Effect.gen(function* () {
      const s = yield* scene;

      s.given(validSignIn)
        .submit(role("form"))
        .expect(role("button", { name: "Signing in..." }))
        .toHaveAttribute(ariaDisabled, "true")
        .resolve(SignIn, LoginPageMessage.FailedSignIn({ problem }))
        .resolve(focused(EmailField), { found: true })
        .expect(role("alert"))
        .toHaveText(shown);
    }),
  );

  it.effect("a held sign-in locks the fields and the mode switch until it answers", () =>
    Effect.gen(function* () {
      const s = yield* scene;

      s.given(validSignIn)
        .submit(role("form"))
        .expect(role("button", { name: "Signing in..." }))
        .toHaveAttribute(ariaDisabled, "true")
        .expect(label("Email"))
        .toBeDisabled()
        .expect(label("Password"))
        .toBeDisabled()
        .expect(role("button", { name: "Create an account" }))
        .toBeDisabled()
        .expect(role("button", { name: "Email me a sign-in link" }))
        .toHaveAttribute(ariaDisabled, "true")
        .keepPending(SignIn);

      expect(() => s.type(label("Email"), "kim@example.com")).toThrow(`nothing handles "input"`);
      expect(() => s.type(label("Password"), "another password")).toThrow(`nothing handles "input"`);

      s.expectExact(SignIn)
        .resolve(SignIn, LoginPageMessage.FailedSignIn({ problem: AuthProblem.InvalidCredentials() }))
        .resolve(focused(EmailField), { found: true })
        .expect(label("Password"))
        .toBeDisabled(false)
        .expect(role("button", { name: "Create an account" }))
        .toBeDisabled(false)
        .expect(signInButton)
        .toHaveAttribute(ariaDisabled, false);
    }),
  );

  it.effect("switches to sign-up and asks for a name", () =>
    Effect.gen(function* () {
      const s = yield* scene;

      s.click(role("button", { name: "Create an account" }))
        .expect(role("heading", { name: "Create Account" }))
        .toExist()
        .expect(label("Name"))
        .toExist();
    }),
  );

  it.effect("tells the user where the magic link went", () =>
    Effect.gen(function* () {
      const s = yield* scene;

      s.type(label("Email"), "sam@example.com")
        .click(role("button", { name: "Email me a sign-in link" }))
        .resolve(SendMagicLink, LoginPageMessage.SucceededSendMagicLink({ email: "sam@example.com" }))
        .resolve(focused(EmailField), { found: true })
        .expect(Locator.text("Check sam@example.com for a sign-in link."))
        .toExist();
    }),
  );
});

describe("password reset", () => {
  it.effect(
    "asks for a reset link from the sign-in form and says where it went, whether or not the address has an account",
    () =>
      Effect.gen(function* () {
        const s = yield* scene;

        s.click(role("button", { name: "Forgot your password?" }))
          .expect(role("heading", { name: "Reset your password" }))
          .toExist()
          .expect(label("Password"))
          .toBeAbsent()
          .type(label("Email"), "sam@example.com")
          .submit(role("form"))
          .expect(role("button", { name: "Sending..." }))
          .toHaveAttribute(ariaDisabled, "true")
          .resolve(RequestPasswordReset, LoginPageMessage.SucceededRequestPasswordReset({ email: "sam@example.com" }))
          .resolve(focused(EmailField), { found: true })
          .expect(role("status"))
          .toHaveText(
            "If sam@example.com has an account with a password, we sent it a link to choose a new one. The link works for 30 minutes.",
          );
      }),
  );

  it.effect("says to wait a minute when the gateway refuses the request", () =>
    Effect.gen(function* () {
      const s = yield* scene;

      s.given(UiStruct.evolve(initModel(), { email: Valid({ value: "sam@example.com" }) }))
        .click(role("button", { name: "Forgot your password?" }))
        .submit(role("form"))
        .resolve(
          RequestPasswordReset,
          LoginPageMessage.FailedRequestPasswordReset({ problem: AuthProblem.TooManyRequests() }),
        )
        .resolve(focused(EmailField), { found: true })
        .expect(role("alert"))
        .toHaveText("Too many attempts from this network. Wait a minute, then try again.");
    }),
  );

  it.effect("sets a new password from the link, then leaves the link's address and asks to sign in", () =>
    Effect.gen(function* () {
      const s = yield* landedWith("t0ken");

      s.expect(role("heading", { name: "Choose a new password" }))
        .toExist()
        .expect(label("Email"))
        .toBeAbsent()
        .expect(role("button", { name: "Set new password" }))
        .toHaveAttribute(ariaDisabled, "true")
        .type(label("New password"), "a fresh password")
        .submit(role("form"))
        .expect(role("button", { name: "Saving..." }))
        .toHaveAttribute(ariaDisabled, "true")
        .resolve(ResetPassword, LoginPageMessage.SucceededResetPassword())
        .resolve(Router.Replace, "navigated")
        .resolve(focused(EmailField), { found: true })
        .expect(role("heading", { name: "Sign In" }))
        .toExist()
        .expect(role("status"))
        .toHaveText("Your password is changed, and every device was signed out. Sign in with your new password.");
    }),
  );

  it.effect("asks for a new link when the reset answers that the link is spent", () =>
    Effect.gen(function* () {
      const s = yield* landedWith("t0ken");

      s.type(label("New password"), "a fresh password")
        .submit(role("form"))
        .resolve(ResetPassword, LoginPageMessage.FailedResetPassword({ problem: AuthProblem.ResetLinkInvalid() }))
        .resolve(focused(EmailField), { found: true })
        .expect(role("heading", { name: "Reset your password" }))
        .toExist()
        .expect(role("alert"))
        .toHaveText("That reset link has expired or was already used. Ask for a new one below.");
    }),
  );

  it.effect("keeps the auth Worker's unavailability on the form, so the new password can be sent again", () =>
    Effect.gen(function* () {
      const s = yield* landedWith("t0ken");

      s.type(label("New password"), "a fresh password")
        .submit(role("form"))
        .resolve(ResetPassword, LoginPageMessage.FailedResetPassword({ problem: AuthProblem.Unavailable() }))
        .resolve(focused(PasswordField), { found: true })
        .expect(role("alert"))
        .toHaveText("Sign-in is unavailable right now. Try again in a moment.")
        .expect(role("button", { name: "Set new password" }))
        .toHaveAttribute(ariaDisabled, false);
    }),
  );
});

/** The field `labelText` names is invalid: it carries `aria-invalid` and points at its description, which says `message`. */
const showsFieldError =
  (labelText: string, id: string, message: string) =>
  <S extends HtmlScene.Steps.Any>(s: S): S =>
    s
      .expect(label(labelText))
      .toHaveAttributes({ "aria-invalid": "true", "aria-describedby": `${id}-description` })
      .expect(Locator.attr("id", `${id}-description`))
      .toHaveText(message);

const showsNoFieldError =
  (labelText: string, id: string) =>
  <S extends HtmlScene.Steps.Any>(s: S): S =>
    s
      .expect(label(labelText))
      .toHaveAttributes({ "aria-invalid": false, "aria-describedby": false })
      .expect(Locator.attr("id", `${id}-description`))
      .toBeAbsent();

describe("login field errors", () => {
  const signUp = UiStruct.evolve(initModel(), { mode: Mode.SignUp() });

  const choosing = UiStruct.evolve(initModel(), { mode: Mode.ChooseNewPassword({ token: redactResetToken("t0ken") }) });

  it.effect.each([
    { model: initModel(), field: "Email", id: "email", invalid: "", message: "Email is required" },
    { model: initModel(), field: "Email", id: "email", invalid: "sam@", message: "Please enter a valid email" },
    { model: initModel(), field: "Password", id: "password", invalid: "", message: "Password is required" },
    { model: signUp, field: "Name", id: "name", invalid: "", message: "Name is required" },
    { model: signUp, field: "Email", id: "email", invalid: "sam", message: "Please enter a valid email" },
    { model: signUp, field: "Password", id: "password", invalid: "short", message: "Must be at least 8 characters" },
    {
      model: choosing,
      field: "New password",
      id: "password",
      invalid: "short",
      message: "Must be at least 8 characters",
    },
  ] as const)('$field given "$invalid" says $message', ({ model, field, id, invalid, message }) =>
    Effect.gen(function* () {
      const s = yield* scene;

      s.given(model)
        .type(label(field), invalid)
        .pipe(showsFieldError(field, id, message));
    }),
  );

  it.effect.each([
    { model: initModel(), field: "Email", id: "email", valid: "sam@example.com" },
    { model: initModel(), field: "Password", id: "password", valid: "x" },
    { model: signUp, field: "Name", id: "name", valid: "Sam" },
    { model: signUp, field: "Password", id: "password", valid: "correct horse" },
    { model: choosing, field: "New password", id: "password", valid: "correct horse" },
  ] as const)('$field given "$valid" after a blank shows no error', ({ model, field, id, valid }) =>
    Effect.gen(function* () {
      const s = yield* scene;

      s.given(model).type(label(field), "").type(label(field), valid).pipe(showsNoFieldError(field, id));
    }),
  );
});

describe("login notices", () => {
  const typed = UiStruct.evolve(initModel(), { email: Valid({ value: "sam@example.com" }) });

  it.effect.each([
    {
      model: UiStruct.evolve(typed, {
        mode: Mode.SignUp(),
        submission: Submission.Failed({ problem: AuthProblem.SignUpRejected() }),
      }),
      role: "alert",
      text: "Check your name, email and password",
    },
    {
      model: UiStruct.evolve(typed, {
        mode: Mode.SignUp(),
        submission: Submission.SentVerification({ email: "sam@example.com" }),
      }),
      role: "status",
      text: "Check sam@example.com for a link to verify your account.",
    },
    {
      model: UiStruct.evolve(typed, { submission: Submission.SentMagicLink({ email: "sam@example.com" }) }),
      role: "status",
      text: "Check sam@example.com for a sign-in link.",
    },
    {
      model: UiStruct.evolve(initModel(), {
        mode: Mode.ChooseNewPassword({ token: redactResetToken("t0ken") }),
        submission: Submission.Failed({ problem: AuthProblem.PasswordRejected() }),
      }),
      role: "alert",
      text: "Choose a password of 8 to 128 characters",
    },
  ] as const)("shows $text as its one $role region", ({ model, role: shownRole, text }) =>
    Effect.gen(function* () {
      const s = yield* scene;

      s.given(model).expect(role(shownRole)).toHaveText(text);
    }),
  );
});

/** The whole page with its Commands, on Effect UI's test host, which runs a focus as a browser would. */
const onTestHost =
  (route: LoginPageRoute, session: Partial<typeof AuthSession.Service>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(
      Layer.build(
        Layer.mergeAll(
          Layer.mock(AuthSession, session),
          Router.memory({ routes: ApplicationRoute, url: ApplicationRoute.print(route) }),
        ).pipe(Layer.provideMerge(TestHost.layer())),
      ),
      (context) => Effect.provideContext(effect, context),
    );

const atResetLink = LoginPageRoute.ResetPassword({ search: { token: [redactResetToken("t0ken")] } });

describe("the login page's fields on the test host", () => {
  it.effect("focuses the Email field after a refused sign-in", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(LoginPage, { initialRoute: LoginPageRoute.Login() });

      yield* play.type(label("Email"), "sam@example.com");
      yield* play.type(label("Password"), "correct horse");
      yield* play.click(signInButton);
      yield* play.expect(role("alert")).toHaveText("Invalid email or password");
      yield* play.expect(label("Email")).toBeFocused();
    }).pipe(onTestHost(LoginPageRoute.Login(), { signIn: () => Effect.fail(InvalidCredentials.make({})) })),
  );

  it.effect("focuses the New password field after the auth Worker refuses the new password", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(LoginPage, { initialRoute: atResetLink });

      yield* play.type(label("New password"), "a fresh password");
      yield* play.click(role("button", { name: "Set new password" }));
      yield* play.expect(role("alert")).toExist();
      yield* play.expect(label("New password")).toBeFocused();
    }).pipe(onTestHost(atResetLink, { resetPassword: () => Effect.fail(PasswordRejected.make({})) })),
  );

  it.effect("sends what is typed in each sign-up field to that field of the Model", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(LoginPage, { initialRoute: LoginPageRoute.Login() });

      yield* play.click(role("button", { name: "Create an account" }));
      yield* play.type(label("Name"), "Sam");
      yield* play.type(label("Email"), "sam@example.com");
      yield* play.type(label("Password"), "correct horse");

      const model = play.root.model();

      expect({
        name: model?.name.value,
        email: model?.email.value,
        password: model === undefined ? undefined : Redacted.value(model.password.value),
      }).toStrictEqual({ name: "Sam", email: "sam@example.com", password: "correct horse" });
    }).pipe(onTestHost(LoginPageRoute.Login(), {})),
  );
});
