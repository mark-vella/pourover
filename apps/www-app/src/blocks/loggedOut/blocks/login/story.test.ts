import * as Redacted from "effect/Redacted";
import { Valid } from "foldkit/fieldValidation";
import { Command, expectNoOutMessage, expectOutMessage, given, message, model, story } from "foldkit/story";
import { modifyFields } from "foldkit/struct";
import { describe, expect } from "vitest";

import { it } from "@effect/vitest";

import { redactPassword } from "../../../../domain/Password.ts";
import { FocusFirstField, SendMagicLink, SignIn, SignUp } from "./command.ts";
import { LoginBlock, layer } from "./index.ts";
import { initModel } from "./init.ts";
import { Message } from "./message.ts";
import { AuthProblem, Mode, Submission } from "./model.ts";
import { OutMessage } from "./outMessage.ts";

const subject = { block: LoginBlock, layer };

const sam = { userId: "u-sam", role: "client", status: "created" } as const;

const validSignIn = modifyFields(initModel(), {
  email: () => Valid({ value: "sam@example.com" }),
  password: () => Valid({ value: redactPassword("correct horse") }),
});

describe("login", () => {
  it.effect("submitting valid credentials signs in and reports the actor", () =>
    story(
      subject,
      given(validSignIn),
      message(Message.SubmittedForm()),
      model((next) => {
        expect(next.submission).toStrictEqual(Submission.Submitting());
      }),
      Command.expectExact(
        SignIn({ email: "sam@example.com", password: redactPassword("correct horse"), stopReminders: false }),
      ),
      Command.resolve(SignIn, Message.SucceededSignIn({ actor: sam })),
      expectOutMessage(OutMessage.SucceededLogin({ actor: sam, stopReminders: false })),
    ),
  );

  it.effect("a refused sign-in records the problem and reports nothing", () =>
    story(
      subject,
      given(validSignIn),
      message(Message.SubmittedForm()),
      Command.resolve(SignIn, Message.FailedSignIn({ problem: AuthProblem.InvalidCredentials() })),
      Command.resolve(FocusFirstField({ id: "email" }), Message.CompletedFocusFirstField()),
      model((next) => {
        expect(next.submission).toStrictEqual(Submission.Failed({ problem: AuthProblem.InvalidCredentials() }));
      }),
      expectNoOutMessage(),
    ),
  );

  it.effect("submitting while a request is in flight sends nothing more", () =>
    story(
      subject,
      given(modifyFields(validSignIn, { submission: () => Submission.Submitting() })),
      message(Message.SubmittedForm()),
      Command.expectNone(),
    ),
  );

  it.effect("edits and mode switches during a held sign-in change nothing and start no second request", () =>
    story(
      subject,
      given(validSignIn),
      message(Message.SubmittedForm()),
      message(Message.ChangedPassword({ value: redactPassword("another password") })),
      message(Message.ChangedEmail({ value: "kim@example.com" })),
      message(Message.ClickedSignUpMode()),
      message(Message.ChangedName({ value: "Kim" })),
      message(Message.SubmittedForm()),
      message(Message.ClickedSendMagicLink()),
      model((next) => {
        expect({
          mode: next.mode,
          name: next.name.value,
          email: next.email.value,
          password: Redacted.value(next.password.value),
          submission: next.submission,
        }).toStrictEqual({
          mode: Mode.SignIn(),
          name: "",
          email: "sam@example.com",
          password: "correct horse",
          submission: Submission.Submitting(),
        });
      }),
      Command.expectExact(
        SignIn({ email: "sam@example.com", password: redactPassword("correct horse"), stopReminders: false }),
      ),
      Command.resolve(SignIn, Message.SucceededSignIn({ actor: sam })),
      expectOutMessage(OutMessage.SucceededLogin({ actor: sam, stopReminders: false })),
    ),
  );

  it.effect("a sign-in from the stop link carries the stop, so a verification mail sent again keeps it", () =>
    story(
      subject,
      given(modifyFields(validSignIn, { stopReminders: () => true })),
      message(Message.SubmittedForm()),
      Command.expectExact(
        SignIn({ email: "sam@example.com", password: redactPassword("correct horse"), stopReminders: true }),
      ),
      Command.resolve(SignIn, Message.FailedSignIn({ problem: AuthProblem.EmailNotVerified() })),
      Command.resolve(FocusFirstField({ id: "email" }), Message.CompletedFocusFirstField()),
      model((next) => {
        expect(next.submission).toStrictEqual(Submission.Failed({ problem: AuthProblem.EmailNotVerified() }));
      }),
      expectNoOutMessage(),
    ),
  );

  it.effect("the stop link arriving during a held sign-in keeps the guard, and the sign-in reports the stop", () =>
    story(
      subject,
      given(validSignIn),
      message(Message.SubmittedForm()),
      message(Message.InformedOfStopRemindersLink()),
      model((next) => {
        expect({ submission: next.submission, stopReminders: next.stopReminders }).toStrictEqual({
          submission: Submission.Submitting(),
          stopReminders: true,
        });
      }),
      message(Message.SubmittedForm()),
      Command.expectExact(
        SignIn({ email: "sam@example.com", password: redactPassword("correct horse"), stopReminders: false }),
      ),
      Command.resolve(SignIn, Message.SucceededSignIn({ actor: sam })),
      expectOutMessage(OutMessage.SucceededLogin({ actor: sam, stopReminders: true })),
    ),
  );

  it.effect("sign-up needs a name and an eight-character password, then waits for the verification mail", () =>
    story(
      subject,
      given(validSignIn),
      message(Message.ClickedSignUpMode()),
      model((next) => {
        expect(next.mode).toStrictEqual(Mode.SignUp());
        expect(next.password._tag).toBe("Valid");
      }),
      message(Message.ChangedPassword({ value: redactPassword("short") })),
      message(Message.SubmittedForm()),
      Command.expectNone(),
      message(Message.ChangedName({ value: "Sam" })),
      message(Message.ChangedPassword({ value: redactPassword("correct horse") })),
      message(Message.SubmittedForm()),
      Command.expectExact(
        SignUp({
          name: "Sam",
          email: "sam@example.com",
          password: redactPassword("correct horse"),
          stopReminders: false,
        }),
      ),
      Command.resolve(SignUp, Message.SucceededSignUp({ email: "sam@example.com" })),
      Command.resolve(FocusFirstField({ id: "name" }), Message.CompletedFocusFirstField()),
      model((next) => {
        expect(next.submission).toStrictEqual(Submission.SentVerification({ email: "sam@example.com" }));
      }),
      expectNoOutMessage(),
    ),
  );

  it.effect("a magic link needs only a valid email", () =>
    story(
      subject,
      given(initModel()),
      message(Message.ClickedSendMagicLink()),
      Command.expectNone(),
      message(Message.ChangedEmail({ value: "sam@example.com" })),
      message(Message.ClickedSendMagicLink()),
      Command.expectExact(SendMagicLink({ email: "sam@example.com", stopReminders: false })),
      Command.resolve(SendMagicLink, Message.SucceededSendMagicLink({ email: "sam@example.com" })),
      Command.resolve(FocusFirstField({ id: "email" }), Message.CompletedFocusFirstField()),
      model((next) => {
        expect(next.submission).toStrictEqual(Submission.SentMagicLink({ email: "sam@example.com" }));
      }),
    ),
  );
});
