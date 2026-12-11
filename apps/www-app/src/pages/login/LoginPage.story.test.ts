import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as Router from "effect/ui/Router";
import * as Story from "effect/ui/testing/Story";
import * as UiStruct from "effect/ui/UiStruct";
import { describe, expect } from "vitest";

import { it } from "@effect/vitest";

import * as FieldModule from "@pourover/ui-www/Field";

import { redactPassword } from "../../domain/Password.ts";
import { redactResetToken } from "../../domain/ResetToken.ts";
import { LoginPageRoute, stopRemindersSearch } from "../../routes.ts";
import * as LoginCommand from "./command.ts";
import { LoginPageNoDeps } from "./LoginPage.ts";
import { LoginPageEvents, LoginPageMessage } from "./message.ts";
import * as Model from "./model.ts";

const sam = { userId: "u-sam", role: "client", status: "created" } as const;

const atLogin = LoginPageRoute.Login();

const story = Story.make(LoginPageNoDeps, { initialRoute: atLogin });

const focused = (ref: typeof LoginCommand.EmailField) => HtmlCommand.Focus.make({ ref });

const validSignIn = UiStruct.evolve(Model.initModel(), {
  email: FieldModule.Valid({ value: "sam@example.com" }),
  password: FieldModule.Valid({ value: redactPassword("correct horse") }),
});

it.effect("submitting valid credentials signs in and reports the actor", () =>
  story.pipe(
    Effect.map((s) => {
      s.given(validSignIn).send(LoginPageMessage.SubmittedForm());

      expect(s.model.submission).toStrictEqual(Model.Submission.Submitting());

      s.expectExact(
        LoginCommand.SignIn.make({
          email: "sam@example.com",
          password: redactPassword("correct horse"),
          stopReminders: false,
        }),
      )
        .resolve(LoginCommand.SignIn, LoginPageMessage.SucceededSignIn({ actor: sam }))
        .emitted(LoginPageEvents.SucceededLogin({ actor: sam, stopReminders: false }));
    }),
  ),
);

it.effect("a refused sign-in records the problem and reports nothing", () =>
  story.pipe(
    Effect.map((s) => {
      s.given(validSignIn)
        .send(LoginPageMessage.SubmittedForm())
        .resolve(
          LoginCommand.SignIn,
          LoginPageMessage.FailedSignIn({ problem: Model.AuthProblem.InvalidCredentials() }),
        )
        .resolve(focused(LoginCommand.EmailField), { found: true });

      expect(s.model.submission).toStrictEqual(
        Model.Submission.Failed({ problem: Model.AuthProblem.InvalidCredentials() }),
      );
      expect(s.current.emitted).toStrictEqual([]);
    }),
  ),
);

it.effect("submitting while a request is in flight sends nothing more", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(UiStruct.evolve(validSignIn, { submission: Model.Submission.Submitting() }))
        .send(LoginPageMessage.SubmittedForm())
        .expectNone(),
    ),
  ),
);

it.effect("edits and mode switches during a held sign-in change nothing and start no second request", () =>
  story.pipe(
    Effect.map((s) => {
      s.given(validSignIn)
        .send(LoginPageMessage.SubmittedForm())
        .keepPending(LoginCommand.SignIn)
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
        mode: Model.Mode.SignIn(),
        name: "",
        email: "sam@example.com",
        password: "correct horse",
        submission: Model.Submission.Submitting(),
      });

      s.expectExact(
        LoginCommand.SignIn.make({
          email: "sam@example.com",
          password: redactPassword("correct horse"),
          stopReminders: false,
        }),
      )
        .resolve(LoginCommand.SignIn, LoginPageMessage.SucceededSignIn({ actor: sam }))
        .emitted(LoginPageEvents.SucceededLogin({ actor: sam, stopReminders: false }));
    }),
  ),
);

it.effect("a sign-in from the stop link carries the stop, so a verification mail sent again keeps it", () =>
  story.pipe(
    Effect.map((s) => {
      s.given(UiStruct.evolve(validSignIn, { stopReminders: true }))
        .send(LoginPageMessage.SubmittedForm())
        .expectExact(
          LoginCommand.SignIn.make({
            email: "sam@example.com",
            password: redactPassword("correct horse"),
            stopReminders: true,
          }),
        )
        .resolve(LoginCommand.SignIn, LoginPageMessage.FailedSignIn({ problem: Model.AuthProblem.EmailNotVerified() }))
        .resolve(focused(LoginCommand.EmailField), { found: true });

      expect(s.model.submission).toStrictEqual(
        Model.Submission.Failed({ problem: Model.AuthProblem.EmailNotVerified() }),
      );
      expect(s.current.emitted).toStrictEqual([]);
    }),
  ),
);

it.effect("the stop link arriving during a held sign-in keeps the guard, and the sign-in reports the stop", () =>
  story.pipe(
    Effect.map((s) => {
      s.given(validSignIn)
        .send(LoginPageMessage.SubmittedForm())
        .keepPending(LoginCommand.SignIn)
        .subscription(
          "effect/ui/Router",
          LoginPageMessage.ChangedRoute({ route: LoginPageRoute.Login({ search: stopRemindersSearch(true) }) }),
        );

      expect({ submission: s.model.submission, stopReminders: s.model.stopReminders }).toStrictEqual({
        submission: Model.Submission.Submitting(),
        stopReminders: true,
      });

      s.send(LoginPageMessage.SubmittedForm())
        .expectExact(
          LoginCommand.SignIn.make({
            email: "sam@example.com",
            password: redactPassword("correct horse"),
            stopReminders: false,
          }),
        )
        .resolve(LoginCommand.SignIn, LoginPageMessage.SucceededSignIn({ actor: sam }))
        .emitted(LoginPageEvents.SucceededLogin({ actor: sam, stopReminders: true }));
    }),
  ),
);

it.effect("sign-up needs a name and an eight-character password, then waits for the verification mail", () =>
  story.pipe(
    Effect.map((s) => {
      s.given(validSignIn).send(LoginPageMessage.ClickedSignUpMode());

      expect(s.model.mode).toStrictEqual(Model.Mode.SignUp());
      expect(s.model.password).toStrictEqual(FieldModule.Valid({ value: redactPassword("correct horse") }));

      s.send(LoginPageMessage.ChangedPassword({ value: redactPassword("short") }))
        .send(LoginPageMessage.SubmittedForm())
        .expectNone()
        .send(LoginPageMessage.ChangedName({ value: "Sam" }))
        .send(LoginPageMessage.ChangedPassword({ value: redactPassword("correct horse") }))
        .send(LoginPageMessage.SubmittedForm())
        .expectExact(
          LoginCommand.SignUp.make({
            name: "Sam",
            email: "sam@example.com",
            password: redactPassword("correct horse"),
            stopReminders: false,
          }),
        )
        .resolve(LoginCommand.SignUp, LoginPageMessage.SucceededSignUp({ email: "sam@example.com" }))
        .resolve(focused(LoginCommand.NameField), { found: true });

      expect(s.model.submission).toStrictEqual(Model.Submission.SentVerification({ email: "sam@example.com" }));
      expect(s.current.emitted).toStrictEqual([]);
    }),
  ),
);

it.effect("a magic link needs only a valid email", () =>
  story.pipe(
    Effect.map((s) => {
      s.given(Model.initModel())
        .send(LoginPageMessage.ClickedSendMagicLink())
        .expectNone()
        .send(LoginPageMessage.ChangedEmail({ value: "sam@example.com" }))
        .send(LoginPageMessage.ClickedSendMagicLink())
        .expectExact(LoginCommand.SendMagicLink.make({ email: "sam@example.com", stopReminders: false }))
        .resolve(LoginCommand.SendMagicLink, LoginPageMessage.SucceededSendMagicLink({ email: "sam@example.com" }))
        .resolve(focused(LoginCommand.EmailField), { found: true });

      expect(s.model.submission).toStrictEqual(Model.Submission.SentMagicLink({ email: "sam@example.com" }));
    }),
  ),
);

describe("the address the page opens at", () => {
  it.effect("opens the sign-in form at /login, keeping the mail's stop", () =>
    Effect.gen(function* () {
      const plain = yield* story;

      const stopping = yield* Story.make(LoginPageNoDeps, {
        initialRoute: LoginPageRoute.Login({ search: stopRemindersSearch(true) }),
      });

      expect([plain.model, stopping.model]).toStrictEqual([
        Model.initModel(),
        UiStruct.evolve(Model.initModel(), { stopReminders: true }),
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
        landed: Model.Mode.guards.ChooseNewPassword(landed.model.mode)
          ? Option.some(landed.model.mode.token).pipe(Option.map(Redacted.value))
          : Option.none(),
        cleared: cleared.model.mode,
        empty: empty.model.mode,
      }).toStrictEqual({
        landed: Option.some("t0ken"),
        cleared: Model.Mode.RequestReset(),
        empty: Model.Mode.RequestReset(),
      });
    }),
  );

  it.effect("a reset link opened while the page shows opens the new-password form with an empty password", () =>
    story.pipe(
      Effect.map((s) => {
        s.given(
          UiStruct.evolve(validSignIn, {
            submission: Model.Submission.Failed({ problem: Model.AuthProblem.InvalidCredentials() }),
          }),
        ).subscription(
          "effect/ui/Router",
          LoginPageMessage.ChangedRoute({
            route: LoginPageRoute.ResetPassword({ search: { token: [redactResetToken("t0ken")] } }),
          }),
        );

        expect({
          token: Model.Mode.guards.ChooseNewPassword(s.model.mode)
            ? Redacted.value(s.model.mode.token)
            : s.model.mode._tag,
          password: { tag: s.model.password._tag, value: Redacted.value(s.model.password.value) },
          submission: s.model.submission,
        }).toStrictEqual({
          token: "t0ken",
          password: { tag: "NotValidated", value: "" },
          submission: Model.Submission.Idle(),
        });

        s.send(LoginPageMessage.ChangedPassword({ value: redactPassword("a fresh password") }))
          .send(LoginPageMessage.SubmittedForm())
          .expectExact(
            LoginCommand.ResetPassword.make({
              token: redactResetToken("t0ken"),
              newPassword: redactPassword("a fresh password"),
            }),
          )
          .resolve(
            LoginCommand.ResetPassword,
            LoginPageMessage.FailedResetPassword({ problem: Model.AuthProblem.Unavailable() }),
          )
          .resolve(focused(LoginCommand.PasswordField), { found: true });
      }),
    ),
  );

  it.effect("a set password leaves the link's address for the sign-in form", () =>
    Story.make(LoginPageNoDeps, {
      initialRoute: LoginPageRoute.ResetPassword({ search: { token: [redactResetToken("t0ken")] } }),
    }).pipe(
      Effect.map((landed) => {
        landed
          .send(LoginPageMessage.ChangedPassword({ value: redactPassword("a fresh password") }))
          .send(LoginPageMessage.SubmittedForm())
          .resolve(LoginCommand.ResetPassword, LoginPageMessage.SucceededResetPassword())
          .expectExact(Router.Replace.make({ route: LoginPageRoute.Login() }), focused(LoginCommand.EmailField))
          .resolve(Router.Replace, "navigated")
          .resolve(focused(LoginCommand.EmailField), { found: true });

        expect({ mode: landed.model.mode, submission: landed.model.submission }).toStrictEqual({
          mode: Model.Mode.SignIn(),
          submission: Model.Submission.PasswordReset(),
        });
      }),
    ),
  );
});
