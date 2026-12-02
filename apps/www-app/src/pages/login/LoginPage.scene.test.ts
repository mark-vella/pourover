import * as Effect from "effect/Effect";
import { describe, expect } from "vitest";

import * as HtmlCommand from "@effect/ui/html/HtmlCommand";
import * as HtmlLocator from "@effect/ui/html/testing/HtmlLocator";
import * as HtmlScene from "@effect/ui/html/testing/HtmlScene";
import * as Router from "@effect/ui/Router";
import * as Locator from "@effect/ui/testing/Locator";
import * as UiStruct from "@effect/ui/UiStruct";
import { it } from "@effect/vitest";

import { Valid } from "@pourover/ui-www/Field";

import { redactPassword } from "../../domain/Password.ts";
import { redactResetToken } from "../../domain/ResetToken.ts";
import { LoginPageRoute } from "../../routes.ts";
import { EmailField, PasswordField, RequestPasswordReset, ResetPassword, SendMagicLink, SignIn } from "./command.ts";
import { LoginPageNoDeps } from "./LoginPage.ts";
import { LoginPageMessage } from "./message.ts";
import { AuthProblem, initModel } from "./model.ts";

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

// `@pourover/ui-www`'s Button marks a disabled button with `aria-disabled`, as Foldkit's did; Effect UI's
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
