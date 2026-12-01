import { Valid } from "foldkit/fieldValidation";
import { Command, click, expect, given, label, role, scene, submit, text, type } from "foldkit/scene";
import { modifyFields } from "foldkit/struct";
import { describe } from "vitest";

import { it } from "@effect/vitest";

import { redactPassword } from "../../../../domain/Password.ts";
import { redactResetToken } from "../../../../domain/ResetToken.ts";
import {
  FocusFirstField,
  LeaveResetPage,
  RequestPasswordReset,
  ResetPassword,
  SendMagicLink,
  SignIn,
} from "./command.ts";
import { LoginBlock, layer } from "./index.ts";
import { initModel, landedOn } from "./init.ts";
import { Message } from "./message.ts";
import { AuthProblem } from "./model.ts";

const subject = { block: LoginBlock, layer };

const validSignIn = modifyFields(initModel(), {
  email: () => Valid({ value: "sam@example.com" }),
  password: () => Valid({ value: redactPassword("correct horse") }),
});

const signInButton = role("button", { name: "Sign In" });

describe("login view", () => {
  it.effect("renders the sign-in form with its submit button disabled until the fields are valid", () =>
    scene(
      subject,
      given(initModel()),
      expect(role("heading", { name: "Sign In" })).toExist(),
      expect(signInButton).toBeDisabled(),
      type(label("Email"), "sam@example.com"),
      type(label("Password"), "correct horse"),
      expect(signInButton).toBeEnabled(),
    ),
  );

  it.effect.each<readonly [typeof AuthProblem.Type, string]>([
    [AuthProblem.InvalidCredentials(), "Invalid email or password"],
    [AuthProblem.EmailNotVerified(), "Verify your email first. We sent you a new link."],
    [AuthProblem.Unavailable(), "Sign-in is unavailable right now. Try again in a moment."],
  ])("shows %o as %s", ([problem, shown]) =>
    scene(
      subject,
      given(validSignIn),
      submit(role("form")),
      expect(role("button", { name: "Signing in..." })).toBeDisabled(),
      Command.resolve(SignIn, Message.FailedSignIn({ problem })),
      Command.resolve(FocusFirstField({ id: "email" }), Message.CompletedFocusFirstField()),
      expect(role("alert")).toHaveText(shown),
    ),
  );

  it.effect("a held sign-in locks the fields and the mode switch until it answers", () =>
    scene(
      subject,
      given(validSignIn),
      submit(role("form")),
      expect(role("button", { name: "Signing in..." })).toBeDisabled(),
      expect(label("Email")).toBeDisabled(),
      expect(label("Email")).not.toHaveHandler("input"),
      expect(label("Password")).toBeDisabled(),
      expect(label("Password")).not.toHaveHandler("input"),
      expect(role("button", { name: "Create an account" })).toBeDisabled(),
      expect(role("button", { name: "Email me a sign-in link" })).toBeDisabled(),
      Command.expectExact(SignIn),
      Command.resolve(SignIn, Message.FailedSignIn({ problem: AuthProblem.InvalidCredentials() })),
      Command.resolve(FocusFirstField({ id: "email" }), Message.CompletedFocusFirstField()),
      expect(label("Password")).toBeEnabled(),
      expect(role("button", { name: "Create an account" })).toBeEnabled(),
      expect(signInButton).toBeEnabled(),
    ),
  );

  it.effect("switches to sign-up and asks for a name", () =>
    scene(
      subject,
      given(initModel()),
      click(role("button", { name: "Create an account" })),
      expect(role("heading", { name: "Create Account" })).toExist(),
      expect(label("Name")).toExist(),
    ),
  );

  it.effect("tells the user where the magic link went", () =>
    scene(
      subject,
      given(initModel()),
      type(label("Email"), "sam@example.com"),
      click(role("button", { name: "Email me a sign-in link" })),
      Command.resolve(SendMagicLink, Message.SucceededSendMagicLink({ email: "sam@example.com" })),
      Command.resolve(FocusFirstField({ id: "email" }), Message.CompletedFocusFirstField()),
      expect(text("Check sam@example.com for a sign-in link.")).toExist(),
    ),
  );
});

const landedWith = (token: string) => ({ ...initModel(), ...landedOn(redactResetToken(token)) });

describe("password reset", () => {
  it.effect(
    "asks for a reset link from the sign-in form and says where it went, whether or not the address has an account",
    () =>
      scene(
        subject,
        given(initModel()),
        click(role("button", { name: "Forgot your password?" })),
        expect(role("heading", { name: "Reset your password" })).toExist(),
        expect(label("Password")).not.toExist(),
        type(label("Email"), "sam@example.com"),
        submit(role("form")),
        expect(role("button", { name: "Sending..." })).toBeDisabled(),
        Command.resolve(RequestPasswordReset, Message.SucceededRequestPasswordReset({ email: "sam@example.com" })),
        Command.resolve(FocusFirstField({ id: "email" }), Message.CompletedFocusFirstField()),
        expect(role("status")).toHaveText(
          "If sam@example.com has an account with a password, we sent it a link to choose a new one. The link works for 30 minutes.",
        ),
      ),
  );

  it.effect("says to wait a minute when the gateway refuses the request", () =>
    scene(
      subject,
      given(modifyFields(initModel(), { email: () => Valid({ value: "sam@example.com" }) })),
      click(role("button", { name: "Forgot your password?" })),
      submit(role("form")),
      Command.resolve(
        RequestPasswordReset,
        Message.FailedRequestPasswordReset({ problem: AuthProblem.TooManyRequests() }),
      ),
      Command.resolve(FocusFirstField({ id: "email" }), Message.CompletedFocusFirstField()),
      expect(role("alert")).toHaveText("Too many attempts from this network. Wait a minute, then try again."),
    ),
  );

  it.effect("sets a new password from the link, then leaves the link's address and asks to sign in", () =>
    scene(
      subject,
      given(landedWith("t0ken")),
      expect(role("heading", { name: "Choose a new password" })).toExist(),
      expect(label("Email")).not.toExist(),
      expect(role("button", { name: "Set new password" })).toBeDisabled(),
      type(label("New password"), "a fresh password"),
      submit(role("form")),
      expect(role("button", { name: "Saving..." })).toBeDisabled(),
      Command.resolve(ResetPassword, Message.SucceededResetPassword()),
      Command.resolve(LeaveResetPage, Message.CompletedLeaveResetPage()),
      Command.resolve(FocusFirstField({ id: "email" }), Message.CompletedFocusFirstField()),
      expect(role("heading", { name: "Sign In" })).toExist(),
      expect(role("status")).toHaveText(
        "Your password is changed, and every device was signed out. Sign in with your new password.",
      ),
    ),
  );

  it.effect("asks for a new link when the reset answers that the link is spent", () =>
    scene(
      subject,
      given(landedWith("t0ken")),
      type(label("New password"), "a fresh password"),
      submit(role("form")),
      Command.resolve(ResetPassword, Message.FailedResetPassword({ problem: AuthProblem.ResetLinkInvalid() })),
      Command.resolve(FocusFirstField({ id: "email" }), Message.CompletedFocusFirstField()),
      expect(role("heading", { name: "Reset your password" })).toExist(),
      expect(role("alert")).toHaveText("That reset link has expired or was already used. Ask for a new one below."),
    ),
  );

  it.effect("keeps the auth Worker's unavailability on the form, so the new password can be sent again", () =>
    scene(
      subject,
      given(landedWith("t0ken")),
      type(label("New password"), "a fresh password"),
      submit(role("form")),
      Command.resolve(ResetPassword, Message.FailedResetPassword({ problem: AuthProblem.Unavailable() })),
      Command.resolve(FocusFirstField({ id: "password" }), Message.CompletedFocusFirstField()),
      expect(role("alert")).toHaveText("Sign-in is unavailable right now. Try again in a moment."),
      expect(role("button", { name: "Set new password" })).toBeEnabled(),
    ),
  );
});
