import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { describe, expect } from "vitest";

import * as HtmlCommand from "@effect/ui/html/HtmlCommand";
import * as Router from "@effect/ui/Router";
import * as Story from "@effect/ui/testing/Story";
import * as UiStruct from "@effect/ui/UiStruct";
import { it } from "@effect/vitest";

import { Valid } from "@pourover/ui-www/Field";

import { redactPassword } from "../../domain/Password.ts";
import { redactResetToken } from "../../domain/ResetToken.ts";
import { LoginPageRoute, stopRemindersSearch } from "../../routes.ts";
import { EmailField, NameField, PasswordField, ResetPassword, SendMagicLink, SignIn, SignUp } from "./command.ts";
import { LoginPageNoDeps } from "./LoginPage.ts";
import { LoginPageEvents, LoginPageMessage } from "./message.ts";
import { AuthProblem, Mode, Submission, initModel } from "./model.ts";

const sam = { userId: "u-sam", role: "client", status: "created" } as const;

const atLogin = LoginPageRoute.Login();

const story = Story.make(LoginPageNoDeps, { initialRoute: atLogin });

const focused = (ref: typeof EmailField) => HtmlCommand.Focus.make({ ref });

const validSignIn = UiStruct.evolve(initModel(), {
  email: Valid({ value: "sam@example.com" }),
  password: Valid({ value: redactPassword("correct horse") }),
});

describe("login", () => {
  it.effect("submitting valid credentials signs in and reports the actor", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(validSignIn).send(LoginPageMessage.SubmittedForm());

      expect(s.model.submission).toStrictEqual(Submission.Submitting());

      s.expectExact(
        SignIn.make({ email: "sam@example.com", password: redactPassword("correct horse"), stopReminders: false }),
      )
        .resolve(SignIn, LoginPageMessage.SucceededSignIn({ actor: sam }))
        .emitted(LoginPageEvents.SucceededLogin({ actor: sam, stopReminders: false }));
    }),
  );

  it.effect("a refused sign-in records the problem and reports nothing", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(validSignIn)
        .send(LoginPageMessage.SubmittedForm())
        .resolve(SignIn, LoginPageMessage.FailedSignIn({ problem: AuthProblem.InvalidCredentials() }))
        .resolve(focused(EmailField), { found: true });

      expect(s.model.submission).toStrictEqual(Submission.Failed({ problem: AuthProblem.InvalidCredentials() }));
      expect(s.current.emitted).toStrictEqual([]);
    }),
  );

  it.effect("submitting while a request is in flight sends nothing more", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(UiStruct.evolve(validSignIn, { submission: Submission.Submitting() }))
        .send(LoginPageMessage.SubmittedForm())
        .expectNone();
    }),
  );

  it.effect("edits and mode switches during a held sign-in change nothing and start no second request", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(validSignIn)
        .send(LoginPageMessage.SubmittedForm())
        .keepPending(SignIn)
        .send(LoginPageMessage.ChangedPassword({ value: redactPassword("another password") }))
        .send(LoginPageMessage.ChangedEmail({ value: "kim@example.com" }))
        .send(LoginPageMessage.ClickedSignUpMode())
        .send(LoginPageMessage.ChangedName({ value: "Kim" }))
        .send(LoginPageMessage.SubmittedForm())
        .send(LoginPageMessage.ClickedSendMagicLink());

      expect({
        mode: s.model.mode,
        name: s.model.name.value,
        email: s.model.email.value,
        password: Redacted.value(s.model.password.value),
        submission: s.model.submission,
      }).toStrictEqual({
        mode: Mode.SignIn(),
        name: "",
        email: "sam@example.com",
        password: "correct horse",
        submission: Submission.Submitting(),
      });

      s.expectExact(
        SignIn.make({ email: "sam@example.com", password: redactPassword("correct horse"), stopReminders: false }),
      )
        .resolve(SignIn, LoginPageMessage.SucceededSignIn({ actor: sam }))
        .emitted(LoginPageEvents.SucceededLogin({ actor: sam, stopReminders: false }));
    }),
  );

  it.effect("a sign-in from the stop link carries the stop, so a verification mail sent again keeps it", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(UiStruct.evolve(validSignIn, { stopReminders: true }))
        .send(LoginPageMessage.SubmittedForm())
        .expectExact(
          SignIn.make({ email: "sam@example.com", password: redactPassword("correct horse"), stopReminders: true }),
        )
        .resolve(SignIn, LoginPageMessage.FailedSignIn({ problem: AuthProblem.EmailNotVerified() }))
        .resolve(focused(EmailField), { found: true });

      expect(s.model.submission).toStrictEqual(Submission.Failed({ problem: AuthProblem.EmailNotVerified() }));
      expect(s.current.emitted).toStrictEqual([]);
    }),
  );

  it.effect("the stop link arriving during a held sign-in keeps the guard, and the sign-in reports the stop", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(validSignIn)
        .send(LoginPageMessage.SubmittedForm())
        .keepPending(SignIn)
        .subscription(
          "@effect/ui/Router",
          LoginPageMessage.ChangedRoute({ route: LoginPageRoute.Login({ search: stopRemindersSearch(true) }) }),
        );

      expect({ submission: s.model.submission, stopReminders: s.model.stopReminders }).toStrictEqual({
        submission: Submission.Submitting(),
        stopReminders: true,
      });

      s.send(LoginPageMessage.SubmittedForm())
        .expectExact(
          SignIn.make({ email: "sam@example.com", password: redactPassword("correct horse"), stopReminders: false }),
        )
        .resolve(SignIn, LoginPageMessage.SucceededSignIn({ actor: sam }))
        .emitted(LoginPageEvents.SucceededLogin({ actor: sam, stopReminders: true }));
    }),
  );

  it.effect("sign-up needs a name and an eight-character password, then waits for the verification mail", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(validSignIn).send(LoginPageMessage.ClickedSignUpMode());

      expect(s.model.mode).toStrictEqual(Mode.SignUp());
      expect(s.model.password._tag).toBe("Valid");

      s.send(LoginPageMessage.ChangedPassword({ value: redactPassword("short") }))
        .send(LoginPageMessage.SubmittedForm())
        .expectNone()
        .send(LoginPageMessage.ChangedName({ value: "Sam" }))
        .send(LoginPageMessage.ChangedPassword({ value: redactPassword("correct horse") }))
        .send(LoginPageMessage.SubmittedForm())
        .expectExact(
          SignUp.make({
            name: "Sam",
            email: "sam@example.com",
            password: redactPassword("correct horse"),
            stopReminders: false,
          }),
        )
        .resolve(SignUp, LoginPageMessage.SucceededSignUp({ email: "sam@example.com" }))
        .resolve(focused(NameField), { found: true });

      expect(s.model.submission).toStrictEqual(Submission.SentVerification({ email: "sam@example.com" }));
      expect(s.current.emitted).toStrictEqual([]);
    }),
  );

  it.effect("a magic link needs only a valid email", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(initModel())
        .send(LoginPageMessage.ClickedSendMagicLink())
        .expectNone()
        .send(LoginPageMessage.ChangedEmail({ value: "sam@example.com" }))
        .send(LoginPageMessage.ClickedSendMagicLink())
        .expectExact(SendMagicLink.make({ email: "sam@example.com", stopReminders: false }))
        .resolve(SendMagicLink, LoginPageMessage.SucceededSendMagicLink({ email: "sam@example.com" }))
        .resolve(focused(EmailField), { found: true });

      expect(s.model.submission).toStrictEqual(Submission.SentMagicLink({ email: "sam@example.com" }));
    }),
  );
});

describe("the address the page opens at", () => {
  it.effect("opens the sign-in form at /login, keeping the mail's stop", () =>
    Effect.gen(function* () {
      const plain = yield* story;

      const stopping = yield* Story.make(LoginPageNoDeps, {
        initialRoute: LoginPageRoute.Login({ search: stopRemindersSearch(true) }),
      });

      expect([plain.model, stopping.model]).toStrictEqual([
        initModel(),
        UiStruct.evolve(initModel(), { stopReminders: true }),
      ]);
    }),
  );

  it.effect("opens a reset link's token as the new-password form, and the page without one as the request form", () =>
    Effect.gen(function* () {
      const landed = yield* Story.make(LoginPageNoDeps, {
        initialRoute: LoginPageRoute.ResetPassword({ search: { token: [redactResetToken("t0ken")] } }),
      });

      const cleared = yield* Story.make(LoginPageNoDeps, { initialRoute: LoginPageRoute.ResetPassword() });

      const empty = yield* Story.make(LoginPageNoDeps, {
        initialRoute: LoginPageRoute.ResetPassword({ search: { token: [redactResetToken("")] } }),
      });

      expect({
        landed: Mode.guards.ChooseNewPassword(landed.model.mode)
          ? Option.some(landed.model.mode.token).pipe(Option.map(Redacted.value))
          : Option.none(),
        cleared: cleared.model.mode,
        empty: empty.model.mode,
      }).toStrictEqual({ landed: Option.some("t0ken"), cleared: Mode.RequestReset(), empty: Mode.RequestReset() });
    }),
  );

  it.effect("a reset link opened while the page shows opens the new-password form with an empty password", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(
        UiStruct.evolve(validSignIn, { submission: Submission.Failed({ problem: AuthProblem.InvalidCredentials() }) }),
      ).subscription(
        "@effect/ui/Router",
        LoginPageMessage.ChangedRoute({
          route: LoginPageRoute.ResetPassword({ search: { token: [redactResetToken("t0ken")] } }),
        }),
      );

      expect({
        token: Mode.guards.ChooseNewPassword(s.model.mode) ? Redacted.value(s.model.mode.token) : s.model.mode._tag,
        password: { tag: s.model.password._tag, value: Redacted.value(s.model.password.value) },
        submission: s.model.submission,
      }).toStrictEqual({
        token: "t0ken",
        password: { tag: "NotValidated", value: "" },
        submission: Submission.Idle(),
      });

      s.send(LoginPageMessage.ChangedPassword({ value: redactPassword("a fresh password") }))
        .send(LoginPageMessage.SubmittedForm())
        .expectExact(
          ResetPassword.make({ token: redactResetToken("t0ken"), newPassword: redactPassword("a fresh password") }),
        )
        .resolve(ResetPassword, LoginPageMessage.FailedResetPassword({ problem: AuthProblem.Unavailable() }))
        .resolve(focused(PasswordField), { found: true });
    }),
  );

  it.effect("a set password leaves the link's address for the sign-in form", () =>
    Effect.gen(function* () {
      const landed = yield* Story.make(LoginPageNoDeps, {
        initialRoute: LoginPageRoute.ResetPassword({ search: { token: [redactResetToken("t0ken")] } }),
      });

      landed
        .send(LoginPageMessage.ChangedPassword({ value: redactPassword("a fresh password") }))
        .send(LoginPageMessage.SubmittedForm())
        .resolve(ResetPassword, LoginPageMessage.SucceededResetPassword())
        .expectExact(Router.Replace.make({ route: LoginPageRoute.Login() }), focused(EmailField))
        .resolve(Router.Replace, "navigated")
        .resolve(focused(EmailField), { found: true });

      expect({ mode: landed.model.mode, submission: landed.model.submission }).toStrictEqual({
        mode: Mode.SignIn(),
        submission: Submission.PasswordReset(),
      });
    }),
  );
});
