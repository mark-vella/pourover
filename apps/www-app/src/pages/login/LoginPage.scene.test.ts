import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as HtmlLocator from "effect/ui/html/testing/HtmlLocator";
import * as HtmlPlay from "effect/ui/html/testing/HtmlPlay";
import * as HtmlScene from "effect/ui/html/testing/HtmlScene";
import * as Router from "effect/ui/Router";
import * as Locator from "effect/ui/testing/Locator";
import * as TestHost from "effect/ui/testing/TestHost";
import * as UiStruct from "effect/ui/UiStruct";
import { describe, expect } from "vitest";

import { it } from "@effect/vitest";

import * as FieldModule from "@pourover/ui-www/Field";

import { redactPassword } from "../../domain/Password.ts";
import { redactResetToken } from "../../domain/ResetToken.ts";
import { ApplicationRoute, LoginPageRoute } from "../../routes.ts";
import * as AuthSessionModule from "../../service/AuthSession.ts";
import * as LoginCommand from "./command.ts";
import { LoginPage, LoginPageNoDeps } from "./LoginPage.ts";
import { LoginPageMessage } from "./message.ts";
import * as Model from "./model.ts";

const { label, role } = HtmlLocator;

const scene = HtmlScene.make(LoginPageNoDeps, { initialRoute: LoginPageRoute.Login() });

const landedWith = (token: string) =>
  HtmlScene.make(LoginPageNoDeps, {
    initialRoute: LoginPageRoute.ResetPassword({ search: { token: [redactResetToken(token)] } }),
  });

const focused = (ref: typeof LoginCommand.EmailField) => HtmlCommand.Focus.make({ ref });

const validSignIn = UiStruct.evolve(Model.initModel(), {
  email: FieldModule.Valid({ value: "sam@example.com" }),
  password: FieldModule.Valid({ value: redactPassword("correct horse") }),
});

const signInButton = role("button", { name: "Sign In" });

// `@pourover/ui-www`'s Button marks a disabled button with `aria-disabled`, as the app's buttons did before Effect UI;
// `toBeDisabled` reads only the `disabled` attribute and a disabled fieldset.
const ariaDisabled = "aria-disabled";

describe("login view", () => {
  it.effect("renders the sign-in form with its submit button disabled until the fields are valid", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .expect(role("heading", { name: "Sign In" }))
          .toExist()
          .expect(signInButton)
          .toHaveAttribute(ariaDisabled, "true")
          .type(label("Email"), "sam@example.com")
          .type(label("Password"), "correct horse")
          .expect(signInButton)
          .toHaveAttribute(ariaDisabled, false),
      ),
    ),
  );

  it.effect.each<readonly [Model.AuthProblem, string]>([
    [Model.AuthProblem.InvalidCredentials(), "Invalid email or password"],
    [Model.AuthProblem.EmailNotVerified(), "Verify your email first. We sent you a new link."],
    [Model.AuthProblem.Unavailable(), "Sign-in is unavailable right now. Try again in a moment."],
  ])("shows %o as %s", ([problem, shown]) =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(validSignIn)
          .submit(role("form"))
          .expect(role("button", { name: "Signing in..." }))
          .toHaveAttribute(ariaDisabled, "true")
          .resolve(LoginCommand.SignIn, LoginPageMessage.FailedSignIn({ problem }))
          .resolve(focused(LoginCommand.EmailField), { found: true })
          .expect(role("alert"))
          .toHaveText(shown),
      ),
    ),
  );

  it.effect("a held sign-in locks the fields and the mode switch until it answers", () =>
    scene.pipe(
      Effect.map((s) => {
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
          .keepPending(LoginCommand.SignIn);

        expect(() => s.type(label("Email"), "kim@example.com")).toThrow(`nothing handles "input"`);
        expect(() => s.type(label("Password"), "another password")).toThrow(`nothing handles "input"`);

        s.expectExact(LoginCommand.SignIn)
          .resolve(
            LoginCommand.SignIn,
            LoginPageMessage.FailedSignIn({ problem: Model.AuthProblem.InvalidCredentials() }),
          )
          .resolve(focused(LoginCommand.EmailField), { found: true })
          .expect(label("Password"))
          .toBeDisabled(false)
          .expect(role("button", { name: "Create an account" }))
          .toBeDisabled(false)
          .expect(signInButton)
          .toHaveAttribute(ariaDisabled, false);
      }),
    ),
  );

  it.effect("switches to sign-up and asks for a name", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .click(role("button", { name: "Create an account" }))
          .expect(role("heading", { name: "Create Account" }))
          .toExist()
          .expect(label("Name"))
          .toExist(),
      ),
    ),
  );

  it.effect("tells the user where the magic link went", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .type(label("Email"), "sam@example.com")
          .click(role("button", { name: "Email me a sign-in link" }))
          .resolve(LoginCommand.SendMagicLink, LoginPageMessage.SucceededSendMagicLink({ email: "sam@example.com" }))
          .resolve(focused(LoginCommand.EmailField), { found: true })
          .expect(Locator.text("Check sam@example.com for a sign-in link."))
          .toExist(),
      ),
    ),
  );
});

describe("password reset", () => {
  it.effect(
    "asks for a reset link from the sign-in form and says where it went, whether or not the address has an account",
    () =>
      scene.pipe(
        Effect.map((s) =>
          s
            .click(role("button", { name: "Forgot your password?" }))
            .expect(role("heading", { name: "Reset your password" }))
            .toExist()
            .expect(label("Password"))
            .toBeAbsent()
            .type(label("Email"), "sam@example.com")
            .submit(role("form"))
            .expect(role("button", { name: "Sending..." }))
            .toHaveAttribute(ariaDisabled, "true")
            .resolve(
              LoginCommand.RequestPasswordReset,
              LoginPageMessage.SucceededRequestPasswordReset({ email: "sam@example.com" }),
            )
            .resolve(focused(LoginCommand.EmailField), { found: true })
            .expect(role("status"))
            .toHaveText(
              "If sam@example.com has an account with a password, we sent it a link to choose a new one. The link works for 30 minutes.",
            ),
        ),
      ),
  );

  it.effect("says to wait a minute when the gateway refuses the request", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(UiStruct.evolve(Model.initModel(), { email: FieldModule.Valid({ value: "sam@example.com" }) }))
          .click(role("button", { name: "Forgot your password?" }))
          .submit(role("form"))
          .resolve(
            LoginCommand.RequestPasswordReset,
            LoginPageMessage.FailedRequestPasswordReset({ problem: Model.AuthProblem.TooManyRequests() }),
          )
          .resolve(focused(LoginCommand.EmailField), { found: true })
          .expect(role("alert"))
          .toHaveText("Too many attempts from this network. Wait a minute, then try again."),
      ),
    ),
  );

  it.effect("sets a new password from the link, then leaves the link's address and asks to sign in", () =>
    landedWith("t0ken").pipe(
      Effect.map((s) =>
        s
          .expect(role("heading", { name: "Choose a new password" }))
          .toExist()
          .expect(label("Email"))
          .toBeAbsent()
          .expect(role("button", { name: "Set new password" }))
          .toHaveAttribute(ariaDisabled, "true")
          .type(label("New password"), "a fresh password")
          .submit(role("form"))
          .expect(role("button", { name: "Saving..." }))
          .toHaveAttribute(ariaDisabled, "true")
          .resolve(LoginCommand.ResetPassword, LoginPageMessage.SucceededResetPassword())
          .resolve(Router.Replace, "navigated")
          .resolve(focused(LoginCommand.EmailField), { found: true })
          .expect(role("heading", { name: "Sign In" }))
          .toExist()
          .expect(role("status"))
          .toHaveText("Your password is changed, and every device was signed out. Sign in with your new password."),
      ),
    ),
  );

  it.effect("asks for a new link when the reset answers that the link is spent", () =>
    landedWith("t0ken").pipe(
      Effect.map((s) =>
        s
          .type(label("New password"), "a fresh password")
          .submit(role("form"))
          .resolve(
            LoginCommand.ResetPassword,
            LoginPageMessage.FailedResetPassword({ problem: Model.AuthProblem.ResetLinkInvalid() }),
          )
          .resolve(focused(LoginCommand.EmailField), { found: true })
          .expect(role("heading", { name: "Reset your password" }))
          .toExist()
          .expect(role("alert"))
          .toHaveText("That reset link has expired or was already used. Ask for a new one below."),
      ),
    ),
  );

  it.effect("keeps the auth Worker's unavailability on the form, so the new password can be sent again", () =>
    landedWith("t0ken").pipe(
      Effect.map((s) =>
        s
          .type(label("New password"), "a fresh password")
          .submit(role("form"))
          .resolve(
            LoginCommand.ResetPassword,
            LoginPageMessage.FailedResetPassword({ problem: Model.AuthProblem.Unavailable() }),
          )
          .resolve(focused(LoginCommand.PasswordField), { found: true })
          .expect(role("alert"))
          .toHaveText("Sign-in is unavailable right now. Try again in a moment.")
          .expect(role("button", { name: "Set new password" }))
          .toHaveAttribute(ariaDisabled, false),
      ),
    ),
  );
});

const showsFieldError =
  (expected: { readonly labelText: string; readonly id: string; readonly message: string }) =>
  <S extends HtmlScene.Steps.Any>(s: S): S =>
    s
      .expect(label(expected.labelText))
      .toHaveAttributes({ "aria-invalid": "true", "aria-describedby": `${expected.id}-description` })
      .expect(Locator.attr("id", `${expected.id}-description`))
      .toHaveText(expected.message);

const showsNoFieldError =
  (expected: { readonly labelText: string; readonly id: string }) =>
  <S extends HtmlScene.Steps.Any>(s: S): S =>
    s
      .expect(label(expected.labelText))
      .toHaveAttributes({ "aria-invalid": false, "aria-describedby": false })
      .expect(Locator.attr("id", `${expected.id}-description`))
      .toBeAbsent();

describe("login field errors", () => {
  const signUp = UiStruct.evolve(Model.initModel(), { mode: Model.Mode.SignUp() });

  const choosing = UiStruct.evolve(Model.initModel(), {
    mode: Model.Mode.ChooseNewPassword({ token: redactResetToken("t0ken") }),
  });

  it.effect.each([
    { model: Model.initModel(), field: "Email", id: "email", invalid: "", message: "Email is required" },
    { model: Model.initModel(), field: "Email", id: "email", invalid: "sam@", message: "Please enter a valid email" },
    { model: Model.initModel(), field: "Password", id: "password", invalid: "", message: "Password is required" },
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
  ] as const)('$field given "$invalid" says $message', (entry) =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(entry.model)
          .type(label(entry.field), entry.invalid)
          .pipe(showsFieldError({ labelText: entry.field, id: entry.id, message: entry.message })),
      ),
    ),
  );

  it.effect.each([
    { model: Model.initModel(), field: "Email", id: "email", valid: "sam@example.com" },
    { model: Model.initModel(), field: "Password", id: "password", valid: "x" },
    { model: signUp, field: "Name", id: "name", valid: "Sam" },
    { model: signUp, field: "Password", id: "password", valid: "correct horse" },
    { model: choosing, field: "New password", id: "password", valid: "correct horse" },
  ] as const)('$field given "$valid" after a blank shows no error', (entry) =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(entry.model)
          .type(label(entry.field), "")
          .type(label(entry.field), entry.valid)
          .pipe(showsNoFieldError({ labelText: entry.field, id: entry.id })),
      ),
    ),
  );
});

describe("login notices", () => {
  const typed = UiStruct.evolve(Model.initModel(), { email: FieldModule.Valid({ value: "sam@example.com" }) });

  it.effect.each([
    {
      model: UiStruct.evolve(typed, {
        mode: Model.Mode.SignUp(),
        submission: Model.Submission.Failed({ problem: Model.AuthProblem.SignUpRejected() }),
      }),
      role: "alert",
      text: "Check your name, email and password",
    },
    {
      model: UiStruct.evolve(typed, {
        mode: Model.Mode.SignUp(),
        submission: Model.Submission.SentVerification({ email: "sam@example.com" }),
      }),
      role: "status",
      text: "Check sam@example.com for a link to verify your account.",
    },
    {
      model: UiStruct.evolve(typed, { submission: Model.Submission.SentMagicLink({ email: "sam@example.com" }) }),
      role: "status",
      text: "Check sam@example.com for a sign-in link.",
    },
    {
      model: UiStruct.evolve(Model.initModel(), {
        mode: Model.Mode.ChooseNewPassword({ token: redactResetToken("t0ken") }),
        submission: Model.Submission.Failed({ problem: Model.AuthProblem.PasswordRejected() }),
      }),
      role: "alert",
      text: "Choose a password of 8 to 128 characters",
    },
  ] as const)("shows $text as its one $role region", (entry) =>
    scene.pipe(Effect.map((s) => s.given(entry.model).expect(role(entry.role)).toHaveText(entry.text))),
  );
});

const onTestHost =
  (route: LoginPageRoute, session: Partial<typeof AuthSessionModule.AuthSession.Service>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(
      Layer.build(
        Layer.mergeAll(
          Layer.mock(AuthSessionModule.AuthSession, session),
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
    }).pipe(onTestHost(LoginPageRoute.Login(), { signIn: () => AuthSessionModule.InvalidCredentials.make({}) })),
  );

  it.effect("focuses the New password field after the auth Worker refuses the new password", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(LoginPage, { initialRoute: atResetLink });

      yield* play.type(label("New password"), "a fresh password");
      yield* play.click(role("button", { name: "Set new password" }));
      yield* play.expect(role("alert")).toExist();
      yield* play.expect(label("New password")).toBeFocused();
    }).pipe(onTestHost(atResetLink, { resetPassword: () => AuthSessionModule.PasswordRejected.make({}) })),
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
