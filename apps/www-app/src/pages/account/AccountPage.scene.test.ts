import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as String from "effect/String";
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

import { ReauthenticationRequired } from "@pourover/onboarding/Client/ReauthenticationRequired.rejection";
import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";

import { redactPassword } from "../../domain/Password.ts";
import * as Routes from "../../routes.ts";
import * as AuthSessionModule from "../../service/AuthSession.ts";
import { Onboarding } from "../../service/Onboarding.ts";
import { AccountPage, AccountPageNoDeps } from "./AccountPage.ts";
import * as AccountCommand from "./command.ts";
import { AccountPageEvents, AccountPageMessage } from "./message.ts";
import * as Model from "./model.ts";

const { label, role } = HtmlLocator;

const userId = UserId.make("u-sam");

const sentId = ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

const secondId = ClientCommandId.make("u-sam:1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d");

const atAccount = Routes.LoggedInRoute.Account();

const scene = HtmlScene.make(AccountPageNoDeps, { userId, initialRoute: atAccount });

const signedIn = UiStruct.evolve(Model.initModel(userId, atAccount), {
  identity: Model.Identity.Loaded({ email: "sam@example.com" }),
});

// `@pourover/ui-www`'s Button marks a disabled button with `aria-disabled`, as the app's buttons did before Effect UI;
// `toBeDisabled` reads only the `disabled` attribute and a disabled fieldset.
const ariaDisabled = "aria-disabled";

const holding = (container: Locator.Locator, text: string) =>
  Locator.make(`${container.description} holding ${text}`, (root) =>
    Array.filter(container.all(root), (node) => Function.pipe(Locator.textOf(node), String.includes(text))),
  );

const confirmation = label("To confirm, type your email address, sam@example.com");

const deleteButton = role("button", { name: "Delete my account" });

const firstSend = AccountCommand.DeleteAccount.make({ userId, resend: Option.none() });

const resent = (commandId: ClientCommandId) =>
  AccountCommand.DeleteAccount.make({ userId, resend: Option.some(commandId) });

const failed = (problem: Model.Problem) => AccountPageMessage.FailedDeleteAccount({ problem, commandId: sentId });

const accountForm = role("form", { name: /^(Delete my account|Confirm it's you)$/u });

const confirmHeading = role("heading", { name: "Confirm it's you" });

const passwordField = label("Password");

const confirmWithPassword = role("button", { name: "Confirm with password" });

const sendLink = role("button", { name: "Email me a sign-in link" });

const sendAgain = role("button", { name: "Send again" });

const cancel = role("button", { name: "Cancel" });

const tookTooLong = "That took longer than 10 minutes. Sign in again to confirm.";

const focusedPassword = HtmlCommand.Focus.make({ ref: AccountCommand.PasswordField });

const signInAgain = AccountCommand.SignInAgain.make({
  commandId: sentId,
  email: "sam@example.com",
  password: redactPassword("correct horse"),
});

const waitAfter = (commandId: ClientCommandId) => AccountCommand.WaitBeforeSendingLinkAgain.make({ commandId });

const waited = (commandId: ClientCommandId) => AccountPageMessage.CompletedWaitBeforeSendingLinkAgain({ commandId });

type AccountScene = HtmlScene.Steps<typeof AccountPageNoDeps>;

const confirmed = (s: AccountScene) => s.type(confirmation, "sam@example.com").submit(accountForm);

const askedToConfirm = (s: AccountScene) =>
  s
    .pipe(confirmed)
    .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.ReauthenticationRequired()))
    .resolve(focusedPassword, { found: true });

describe("account view", () => {
  it.effect("shows who is signed in and keeps deletion closed until the client's own email address is typed", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .expect(Locator.text("Signed in as sam@example.com"))
          .toExist()
          .expect(confirmation)
          .toHaveAttribute("autocomplete", "off")
          .expect(deleteButton)
          .toHaveAttribute(ariaDisabled, "true")
          .type(confirmation, "delete")
          .expect(deleteButton)
          .toHaveAttribute(ariaDisabled, "true")
          .submit(accountForm)
          .expectNone()
          .type(confirmation, "sam@example.co")
          .expect(deleteButton)
          .toHaveAttribute(ariaDisabled, "true")
          .type(confirmation, "sam@example.com.mt")
          .expect(deleteButton)
          .toHaveAttribute(ariaDisabled, "true")
          .type(confirmation, " Sam@Example.COM ")
          .expect(deleteButton)
          .toHaveAttribute(ariaDisabled, false)
          .submit(accountForm)
          .expectExact(firstSend)
          .expect(role("button", { name: "Deleting..." }))
          .toHaveAttribute(ariaDisabled, "true")
          .resolve(AccountCommand.DeleteAccount, AccountPageMessage.SucceededDeleteAccount())
          .resolve(AccountCommand.SignOutAfterDeletion, AccountPageMessage.SucceededSignOutAfterDeletion())
          .emitted(AccountPageEvents.DeletedAccount()),
      ),
    ),
  );

  it.effect("a deletion that commits signs out on this device, then reports the account deleted", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(confirmed)
          .resolve(AccountCommand.DeleteAccount, AccountPageMessage.SucceededDeleteAccount())
          .expectExact(AccountCommand.SignOutAfterDeletion)
          .expect(role("button", { name: "Signing out..." }))
          .toHaveAttribute(ariaDisabled, "true")
          .resolve(AccountCommand.SignOutAfterDeletion, AccountPageMessage.SucceededSignOutAfterDeletion())
          .emitted(AccountPageEvents.DeletedAccount()),
      ),
    ),
  );

  it.effect("a sign-out that fails after the deletion says so and signs out again on retry", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(confirmed)
          .resolve(AccountCommand.DeleteAccount, AccountPageMessage.SucceededDeleteAccount())
          .resolve(AccountCommand.SignOutAfterDeletion, AccountPageMessage.FailedSignOutAfterDeletion())
          .expect(
            holding(role("alert"), "Your account is being deleted, but we could not sign you out on this device."),
          )
          .toExist()
          .expect(deleteButton)
          .toHaveAttribute(ariaDisabled, "true")
          .click(role("button", { name: "Try again" }))
          .expectExact(AccountCommand.SignOutAfterDeletion)
          .resolve(AccountCommand.SignOutAfterDeletion, AccountPageMessage.SucceededSignOutAfterDeletion())
          .emitted(AccountPageEvents.DeletedAccount()),
      ),
    ),
  );

  it.effect("a lost reply says the deletion is unconfirmed, and the retry resends under the same id", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(confirmed)
          .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.Unavailable()))
          .expect(holding(role("alert"), "We could not confirm that your account was deleted. Try again in a moment."))
          .toExist()
          .expect(deleteButton)
          .toHaveAttribute(ariaDisabled, false)
          .submit(accountForm)
          .expectExact(resent(sentId))
          .resolve(AccountCommand.DeleteAccount, AccountPageMessage.SucceededDeleteAccount())
          .resolve(AccountCommand.SignOutAfterDeletion, AccountPageMessage.SucceededSignOutAfterDeletion())
          .emitted(AccountPageEvents.DeletedAccount()),
      ),
    ),
  );

  it.effect("a resend refused for a lost session reads the deletion as landed, signs out and reports it deleted", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(confirmed)
          .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.Unavailable()))
          .submit(accountForm)
          .expectExact(resent(sentId))
          .expect(role("button", { name: "Deleting..." }))
          .toHaveAttribute(ariaDisabled, "true")
          .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.SignedOut()))
          .expectExact(AccountCommand.SignOutAfterDeletion)
          .resolve(AccountCommand.SignOutAfterDeletion, AccountPageMessage.SucceededSignOutAfterDeletion())
          .emitted(AccountPageEvents.DeletedAccount()),
      ),
    ),
  );

  it.effect("a resend that is lost again stays unconfirmed under the same id", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(confirmed)
          .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.Unavailable()))
          .submit(accountForm)
          .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.Unavailable()))
          .expect(holding(role("alert"), "We could not confirm that your account was deleted. Try again in a moment."))
          .toExist()
          .submit(accountForm)
          .expectExact(resent(sentId))
          .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.SignedOut()))
          .resolve(AccountCommand.SignOutAfterDeletion, AccountPageMessage.SucceededSignOutAfterDeletion())
          .emitted(AccountPageEvents.DeletedAccount()),
      ),
    ),
  );

  it.effect("a refused deletion shows why and keeps the account page", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(confirmed)
          .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.Forbidden()))
          .expect(holding(role("alert"), "This account cannot be deleted here."))
          .toExist()
          .expect(role("heading", { name: "Your account" }))
          .toExist()
          .submit(accountForm)
          .expectExact(firstSend)
          .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.Forbidden())),
      ),
    ),
  );

  it.effect("a deletion refused for a lost session hands the visitor to sign-in", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(confirmed)
          .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.SignedOut()))
          .emitted(AccountPageEvents.LostSession()),
      ),
    ),
  );

  it.effect("keeps deletion closed while it cannot read who is signed in, and reads it again on retry", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(UiStruct.evolve(Model.initModel(userId, atAccount), { identity: Model.Identity.Unavailable() }))
          .expect(Locator.text("We could not load your account details."))
          .toExist()
          .expect(confirmation)
          .toBeAbsent()
          .expect(deleteButton)
          .toBeAbsent()
          .click(role("button", { name: "Try again" }))
          .expectExact(AccountCommand.LoadSignedInEmail)
          .resolve(
            AccountCommand.LoadSignedInEmail,
            AccountPageMessage.SucceededLoadSignedInEmail({ maybeEmail: Option.some("sam@example.com") }),
          )
          .expect(Locator.text("Signed in as sam@example.com"))
          .toExist()
          .expect(deleteButton)
          .toHaveAttribute(ariaDisabled, "true"),
      ),
    ),
  );
});

describe("account problems", () => {
  it.effect.each([
    {
      model: UiStruct.evolve(Model.initModel(userId, atAccount), { identity: Model.Identity.Unavailable() }),
      text: "We could not load your account details.",
    },
    {
      model: UiStruct.evolve(signedIn, {
        passwordChange: Model.PasswordChange.Failed({ problem: Model.PasswordChangeProblem.Rejected() }),
      }),
      text: "Choose a new password of 8 to 128 characters.",
    },
    {
      model: UiStruct.evolve(signedIn, {
        passwordChange: Model.PasswordChange.Failed({ problem: Model.PasswordChangeProblem.SignedOut() }),
      }),
      text: "Your session has ended. Sign in again.",
    },
  ])("shows $text in an alert", (entry) =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(entry.model)
          .expect(holding(role("alert"), entry.text))
          .toExist(),
      ),
    ),
  );
});

describe("confirming it's you before a deletion", () => {
  it.effect("a deletion refused for an old sign-in asks the client to confirm it's you, with both ways offered", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(confirmed)
          .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.ReauthenticationRequired()))
          .expectExact(focusedPassword)
          .resolve(focusedPassword, { found: true })
          .expect(confirmHeading)
          .toExist()
          .expect(
            Locator.text(
              "To delete your account, sign in again first. This stops someone who has your device or session from deleting it.",
            ),
          )
          .toExist()
          .expect(passwordField)
          .toHaveAttribute("type", "password")
          .expect(passwordField)
          .toHaveAttribute("autocomplete", "current-password")
          .expect(Locator.attr("autocomplete", "username"))
          .toHaveValue("sam@example.com")
          .expect(confirmWithPassword)
          .toHaveAttribute(ariaDisabled, "true")
          .expect(sendLink)
          .toHaveAttribute(ariaDisabled, false)
          .expect(deleteButton)
          .toBeAbsent()
          .expect(role("alert"))
          .toBeAbsent(),
      ),
    ),
  );

  it.effect("a correct password signs in again, then resends the deletion under the id it was refused under", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(askedToConfirm)
          .type(passwordField, "correct horse")
          .expect(confirmWithPassword)
          .toHaveAttribute(ariaDisabled, false)
          .submit(accountForm)
          .expectExact(signInAgain)
          .expect(role("button", { name: "Checking..." }))
          .toHaveAttribute(ariaDisabled, "true")
          .expect(sendLink)
          .toHaveAttribute(ariaDisabled, "true")
          .resolve(AccountCommand.SignInAgain, AccountPageMessage.SucceededSignInAgain({ commandId: sentId }))
          .expectExact(resent(sentId))
          .expect(role("button", { name: "Deleting..." }))
          .toHaveAttribute(ariaDisabled, "true")
          .expect(confirmHeading)
          .toBeAbsent()
          .resolve(AccountCommand.DeleteAccount, AccountPageMessage.SucceededDeleteAccount())
          .expectExact(AccountCommand.SignOutAfterDeletion)
          .resolve(AccountCommand.SignOutAfterDeletion, AccountPageMessage.SucceededSignOutAfterDeletion())
          .emitted(AccountPageEvents.DeletedAccount()),
      ),
    ),
  );

  it.effect("a wrong password says so, empties the field and lets the client try again", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(askedToConfirm)
          .type(passwordField, "wrong horse")
          .submit(accountForm)
          .resolve(
            AccountCommand.SignInAgain,
            AccountPageMessage.FailedSignInAgain({ commandId: sentId, problem: Model.PasswordProblem.Wrong() }),
          )
          .expectExact(focusedPassword)
          .resolve(focusedPassword, { found: true })
          .expect(holding(role("alert"), "That password is not right. If you have no password, use the email link."))
          .toExist()
          .expect(passwordField)
          .toHaveValue("")
          .expect(confirmHeading)
          .toExist()
          .type(passwordField, "correct horse")
          .submit(accountForm)
          .expectExact(signInAgain)
          .resolve(
            AccountCommand.SignInAgain,
            AccountPageMessage.FailedSignInAgain({ commandId: sentId, problem: Model.PasswordProblem.Unchecked() }),
          )
          .expectExact(focusedPassword)
          .resolve(focusedPassword, { found: true })
          .expect(holding(role("alert"), "We could not check your password. Try again in a moment."))
          .toExist(),
      ),
    ),
  );

  it.effect("the email link action sends a sign-in link back to the account page and says where it went", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(askedToConfirm)
          .click(sendLink)
          .expectExact(AccountCommand.SendSignInLink.make({ commandId: sentId, email: "sam@example.com" }))
          .expect(role("button", { name: "Sending..." }))
          .toHaveAttribute(ariaDisabled, "true")
          .resolve(AccountCommand.SendSignInLink, AccountPageMessage.SucceededSendSignInLink({ commandId: sentId }))
          .expectExact(AccountCommand.WaitBeforeSendingLinkAgain)
          .expect(
            holding(
              role("status"),
              "We sent a sign-in link to sam@example.com. Open it within 5 minutes, on this device. It brings you back here.",
            ),
          )
          .toExist()
          .expect(sendAgain)
          .toHaveAttribute(ariaDisabled, "true")
          .expect(confirmWithPassword)
          .toHaveAttribute(ariaDisabled, "true")
          .expect(confirmHeading)
          .toExist()
          .resolve(AccountCommand.WaitBeforeSendingLinkAgain, waited(sentId))
          .expect(sendAgain)
          .toHaveAttribute(ariaDisabled, false)
          .expect(holding(role("status"), "We sent a sign-in link to sam@example.com."))
          .toExist()
          .click(sendAgain)
          .expectExact(AccountCommand.SendSignInLink.make({ commandId: sentId, email: "sam@example.com" }))
          .resolve(AccountCommand.SendSignInLink, AccountPageMessage.SucceededSendSignInLink({ commandId: sentId }))
          .expectExact(AccountCommand.WaitBeforeSendingLinkAgain)
          .expect(sendAgain)
          .toHaveAttribute(ariaDisabled, "true")
          .resolve(AccountCommand.WaitBeforeSendingLinkAgain, waited(sentId)),
      ),
    ),
  );

  it.effect("a refused password keeps a sent link waiting, and the link button says Send again until it is sent", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(askedToConfirm)
          .click(sendLink)
          .resolve(AccountCommand.SendSignInLink, AccountPageMessage.SucceededSendSignInLink({ commandId: sentId }))
          .keepPending(AccountCommand.WaitBeforeSendingLinkAgain)
          .type(passwordField, "wrong horse")
          .submit(accountForm)
          .expectExact(
            AccountCommand.WaitBeforeSendingLinkAgain,
            AccountCommand.SignInAgain.make({
              commandId: sentId,
              email: "sam@example.com",
              password: redactPassword("wrong horse"),
            }),
          )
          .resolve(
            AccountCommand.SignInAgain,
            AccountPageMessage.FailedSignInAgain({ commandId: sentId, problem: Model.PasswordProblem.Wrong() }),
          )
          .resolve(focusedPassword, { found: true })
          .expect(holding(role("alert"), "That password is not right."))
          .toExist()
          .expect(sendAgain)
          .toHaveAttribute(ariaDisabled, "true")
          .resolve(AccountCommand.WaitBeforeSendingLinkAgain, waited(sentId))
          .expect(holding(role("alert"), "That password is not right."))
          .toExist()
          .expect(sendAgain)
          .toHaveAttribute(ariaDisabled, false),
      ),
    ),
  );

  it.effect("the password stays open while a sent link waits to be sent again", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(askedToConfirm)
          .click(sendLink)
          .resolve(AccountCommand.SendSignInLink, AccountPageMessage.SucceededSendSignInLink({ commandId: sentId }))
          .keepPending(AccountCommand.WaitBeforeSendingLinkAgain)
          .type(passwordField, "correct horse")
          .submit(accountForm)
          .expectExact(AccountCommand.WaitBeforeSendingLinkAgain, signInAgain)
          .resolve(AccountCommand.SignInAgain, AccountPageMessage.SucceededSignInAgain({ commandId: sentId }))
          .resolve(AccountCommand.WaitBeforeSendingLinkAgain, waited(sentId))
          .expectExact(resent(sentId))
          .expect(role("button", { name: "Deleting..." }))
          .toHaveAttribute(ariaDisabled, "true")
          .resolve(AccountCommand.DeleteAccount, AccountPageMessage.SucceededDeleteAccount())
          .resolve(AccountCommand.SignOutAfterDeletion, AccountPageMessage.SucceededSignOutAfterDeletion())
          .emitted(AccountPageEvents.DeletedAccount()),
      ),
    ),
  );

  it.effect("a link that could not be sent says so and can be sent again", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(askedToConfirm)
          .click(sendLink)
          .resolve(AccountCommand.SendSignInLink, AccountPageMessage.FailedSendSignInLink({ commandId: sentId }))
          .expect(holding(role("alert"), "We could not send the link. Try again in a moment."))
          .toExist()
          .click(sendLink)
          .expectExact(AccountCommand.SendSignInLink.make({ commandId: sentId, email: "sam@example.com" }))
          .resolve(AccountCommand.SendSignInLink, AccountPageMessage.SucceededSendSignInLink({ commandId: sentId }))
          .resolve(AccountCommand.WaitBeforeSendingLinkAgain, waited(sentId)),
      ),
    ),
  );

  it.effect("a resend after signing in again whose reply is lost stays unconfirmed under the same id", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(askedToConfirm)
          .type(passwordField, "correct horse")
          .submit(accountForm)
          .resolve(AccountCommand.SignInAgain, AccountPageMessage.SucceededSignInAgain({ commandId: sentId }))
          .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.Unavailable()))
          .expect(holding(role("alert"), "We could not confirm that your account was deleted. Try again in a moment."))
          .toExist()
          .expect(deleteButton)
          .toHaveAttribute(ariaDisabled, false)
          .submit(accountForm)
          .expectExact(resent(sentId))
          .resolve(AccountCommand.DeleteAccount, AccountPageMessage.SucceededDeleteAccount())
          .resolve(AccountCommand.SignOutAfterDeletion, AccountPageMessage.SucceededSignOutAfterDeletion())
          .emitted(AccountPageEvents.DeletedAccount()),
      ),
    ),
  );

  it.effect("an unverified address says a verification mail went out", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(askedToConfirm)
          .type(passwordField, "correct horse")
          .submit(accountForm)
          .resolve(
            AccountCommand.SignInAgain,
            AccountPageMessage.FailedSignInAgain({ commandId: sentId, problem: Model.PasswordProblem.Unverified() }),
          )
          .resolve(focusedPassword, { found: true })
          .expect(holding(role("alert"), "Verify your email first. We sent you a new link."))
          .toExist(),
      ),
    ),
  );

  it.effect(
    "cancel returns to the delete form with the typed address cleared, and the next deletion gets a new id",
    () =>
      scene.pipe(
        Effect.map((s) =>
          s
            .given(signedIn)
            .pipe(askedToConfirm)
            .type(passwordField, "correct horse")
            .click(cancel)
            .expect(confirmHeading)
            .toBeAbsent()
            .expect(confirmation)
            .toHaveValue("")
            .expect(deleteButton)
            .toHaveAttribute(ariaDisabled, "true")
            .pipe(confirmed)
            .expectExact(firstSend)
            .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.ReauthenticationRequired()))
            .resolve(focusedPassword, { found: true })
            .expect(passwordField)
            .toHaveValue(""),
        ),
      ),
  );

  it.effect("a password check still running when the client cancels does not act on the delete form", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(askedToConfirm)
          .type(passwordField, "correct horse")
          .submit(accountForm)
          .keepPending(AccountCommand.SignInAgain)
          .click(cancel)
          .resolve(AccountCommand.SignInAgain, AccountPageMessage.SucceededSignInAgain({ commandId: sentId }))
          .expectNone()
          .expect(confirmHeading)
          .toBeAbsent()
          .expect(confirmation)
          .toHaveValue("")
          .expect(deleteButton)
          .toHaveAttribute(ariaDisabled, "true"),
      ),
    ),
  );

  it.effect("a password reply from before a cancel neither deletes nor refuses on the next confirmation", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(askedToConfirm)
          .type(passwordField, "correct horse")
          .submit(accountForm)
          .keepPending(AccountCommand.SignInAgain)
          .click(cancel)
          .pipe(confirmed)
          .resolve(
            AccountCommand.DeleteAccount,
            AccountPageMessage.FailedDeleteAccount({
              problem: Model.Problem.ReauthenticationRequired(),
              commandId: secondId,
            }),
          )
          .resolve(focusedPassword, { found: true })
          .resolve(AccountCommand.SignInAgain, AccountPageMessage.SucceededSignInAgain({ commandId: sentId }))
          .expectNone()
          .expect(confirmHeading)
          .toExist()
          .expect(role("alert"))
          .toBeAbsent()
          .expect(confirmWithPassword)
          .toHaveAttribute(ariaDisabled, "true"),
      ),
    ),
  );

  it.effect("a refused password from before a cancel does not show on the next confirmation", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(askedToConfirm)
          .type(passwordField, "wrong horse")
          .submit(accountForm)
          .keepPending(AccountCommand.SignInAgain)
          .click(cancel)
          .pipe(confirmed)
          .resolve(
            AccountCommand.DeleteAccount,
            AccountPageMessage.FailedDeleteAccount({
              problem: Model.Problem.ReauthenticationRequired(),
              commandId: secondId,
            }),
          )
          .resolve(focusedPassword, { found: true })
          .resolve(
            AccountCommand.SignInAgain,
            AccountPageMessage.FailedSignInAgain({ commandId: sentId, problem: Model.PasswordProblem.Wrong() }),
          )
          .expectNone()
          .expect(role("alert"))
          .toBeAbsent(),
      ),
    ),
  );

  it.effect("a link's wait from before a cancel does not reopen Send again for the next link", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(askedToConfirm)
          .click(sendLink)
          .resolve(AccountCommand.SendSignInLink, AccountPageMessage.SucceededSendSignInLink({ commandId: sentId }))
          .keepPending(AccountCommand.WaitBeforeSendingLinkAgain)
          .click(cancel)
          .pipe(confirmed)
          .resolve(
            AccountCommand.DeleteAccount,
            AccountPageMessage.FailedDeleteAccount({
              problem: Model.Problem.ReauthenticationRequired(),
              commandId: secondId,
            }),
          )
          .resolve(focusedPassword, { found: true })
          .click(sendLink)
          .resolve(AccountCommand.SendSignInLink, AccountPageMessage.SucceededSendSignInLink({ commandId: secondId }))
          .keepPending(waitAfter(secondId))
          .expect(sendAgain)
          .toHaveAttribute(ariaDisabled, "true")
          .resolve(waitAfter(sentId), waited(sentId))
          .expect(sendAgain)
          .toHaveAttribute(ariaDisabled, "true")
          .resolve(waitAfter(secondId), waited(secondId))
          .expect(sendAgain)
          .toHaveAttribute(ariaDisabled, false),
      ),
    ),
  );

  it.effect("cancel after a sent link returns to the delete form, and the link's wait no longer acts", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(askedToConfirm)
          .click(sendLink)
          .resolve(AccountCommand.SendSignInLink, AccountPageMessage.SucceededSendSignInLink({ commandId: sentId }))
          .keepPending(AccountCommand.WaitBeforeSendingLinkAgain)
          .click(cancel)
          .expect(confirmHeading)
          .toBeAbsent()
          .expect(role("status"))
          .toBeAbsent()
          .expect(confirmation)
          .toHaveValue("")
          .resolve(AccountCommand.WaitBeforeSendingLinkAgain, waited(sentId))
          .expect(confirmHeading)
          .toBeAbsent()
          .expect(deleteButton)
          .toHaveAttribute(ariaDisabled, "true"),
      ),
    ),
  );

  it.effect("a deletion refused again after signing in says it took too long and asks again", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(askedToConfirm)
          .expect(Locator.text(tookTooLong))
          .toBeAbsent()
          .type(passwordField, "correct horse")
          .submit(accountForm)
          .resolve(AccountCommand.SignInAgain, AccountPageMessage.SucceededSignInAgain({ commandId: sentId }))
          .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.ReauthenticationRequired()))
          .resolve(focusedPassword, { found: true })
          .expect(confirmHeading)
          .toExist()
          .expect(holding(role("alert"), tookTooLong))
          .toExist()
          .expect(passwordField)
          .toHaveValue("")
          .type(passwordField, "correct horse")
          .expect(confirmWithPassword)
          .toHaveAttribute(ariaDisabled, false)
          .submit(accountForm)
          .expectExact(signInAgain)
          .resolve(AccountCommand.SignInAgain, AccountPageMessage.SucceededSignInAgain({ commandId: sentId }))
          .expectExact(resent(sentId))
          .resolve(AccountCommand.DeleteAccount, AccountPageMessage.SucceededDeleteAccount())
          .resolve(AccountCommand.SignOutAfterDeletion, AccountPageMessage.SucceededSignOutAfterDeletion())
          .emitted(AccountPageEvents.DeletedAccount()),
      ),
    ),
  );

  it.effect("a resend refused for an old sign-in says it took too long", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(confirmed)
          .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.Unavailable()))
          .submit(accountForm)
          .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.ReauthenticationRequired()))
          .resolve(focusedPassword, { found: true })
          .expect(confirmHeading)
          .toExist()
          .expect(holding(role("alert"), tookTooLong))
          .toExist(),
      ),
    ),
  );

  it.effect(
    "a sign-in link that expired or was already used says so on the delete form until a deletion goes out",
    () =>
      scene.pipe(
        Effect.map((s) =>
          s
            .given(UiStruct.evolve(signedIn, { deletion: Model.Deletion.LinkExpired() }))
            .expect(
              holding(
                role("alert"),
                "That sign-in link has expired or was already used. To delete your account, type your email address again.",
              ),
            )
            .toExist()
            .expect(deleteButton)
            .toHaveAttribute(ariaDisabled, "true")
            .pipe(confirmed)
            .expectExact(firstSend)
            .expect(role("alert"))
            .toBeAbsent()
            .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.ReauthenticationRequired()))
            .resolve(focusedPassword, { found: true })
            .expect(confirmHeading)
            .toExist()
            .expect(Locator.text(tookTooLong))
            .toBeAbsent(),
        ),
      ),
  );
});

const router = "effect/ui/Router";

const heard = (route: Routes.LoggedInRoute) => AccountPageMessage.ChangedRoute({ route });

const expiredLink = Routes.LoggedInRoute.Account({ search: { error: ["INVALID_TOKEN"] } });

const linkNotice =
  "That sign-in link has expired or was already used. To delete your account, type your email address again.";

const loaded = AccountPageMessage.SucceededLoadSignedInEmail({ maybeEmail: Option.some("sam@example.com") });

describe("hearing the route", () => {
  it.effect("opening at /account reads who is signed in once, and shows the address it reads", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .expect(Locator.text("Loading your account details..."))
          .toExist()
          .expectExact(AccountCommand.LoadSignedInEmail)
          .resolve(AccountCommand.LoadSignedInEmail, loaded)
          .expect(Locator.text("Signed in as sam@example.com"))
          .toExist()
          .subscription(router, heard(atAccount))
          .expectNone(),
      ),
    ),
  );

  it.effect("a read that finds no session hands the visitor to sign-in", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .resolve(
            AccountCommand.LoadSignedInEmail,
            AccountPageMessage.SucceededLoadSignedInEmail({ maybeEmail: Option.none() }),
          )
          .emitted(AccountPageEvents.LostSession()),
      ),
    ),
  );

  it.effect("opening elsewhere reads nothing until the client comes to /account, and reads once there", () =>
    HtmlScene.make(AccountPageNoDeps, { userId, initialRoute: Routes.LoggedInRoute.Onboarding() }).pipe(
      Effect.map((s) =>
        s
          .expectNone()
          .subscription(router, heard(Routes.LoggedInRoute.Onboarding()))
          .expectNone()
          .subscription(router, heard(atAccount))
          .expectExact(AccountCommand.LoadSignedInEmail)
          .resolve(AccountCommand.LoadSignedInEmail, loaded)
          .subscription(router, heard(Routes.LoggedInRoute.Onboarding()))
          .subscription(router, heard(atAccount))
          .expectNone()
          .expect(Locator.text("Signed in as sam@example.com"))
          .toExist(),
      ),
    ),
  );

  it.effect("coming back to /account after a failed read reads again", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .resolve(AccountCommand.LoadSignedInEmail, AccountPageMessage.FailedLoadSignedInEmail())
          .expect(Locator.text("We could not load your account details."))
          .toExist()
          .subscription(router, heard(Routes.LoggedInRoute.Onboarding()))
          .expectNone()
          .subscription(router, heard(atAccount))
          .expectExact(AccountCommand.LoadSignedInEmail)
          .resolve(AccountCommand.LoadSignedInEmail, loaded)
          .expect(Locator.text("Signed in as sam@example.com"))
          .toExist(),
      ),
    ),
  );

  it.effect("an expired link's address opens the delete form with its notice, which the address clean-up keeps", () =>
    HtmlScene.make(AccountPageNoDeps, { userId, initialRoute: expiredLink }).pipe(
      Effect.map((s) =>
        s
          .expectExact(AccountCommand.LoadSignedInEmail)
          .resolve(AccountCommand.LoadSignedInEmail, loaded)
          .expect(holding(role("alert"), linkNotice))
          .toExist()
          .subscription(router, heard(atAccount))
          .expectNone()
          .expect(holding(role("alert"), linkNotice))
          .toExist(),
      ),
    ),
  );

  it.effect(
    "an expired link's address heard later shows its notice on an idle form, and keeps a deletion to resend",
    () =>
      scene.pipe(
        Effect.map((s) =>
          s
            .given(signedIn)
            .subscription(router, heard(expiredLink))
            .expect(holding(role("alert"), linkNotice))
            .toExist()
            .pipe(confirmed)
            .resolve(AccountCommand.DeleteAccount, failed(Model.Problem.Unavailable()))
            .subscription(router, heard(expiredLink))
            .expect(
              holding(role("alert"), "We could not confirm that your account was deleted. Try again in a moment."),
            )
            .toExist()
            .submit(accountForm)
            .expectExact(resent(sentId))
            .resolve(AccountCommand.DeleteAccount, AccountPageMessage.SucceededDeleteAccount())
            .resolve(AccountCommand.SignOutAfterDeletion, AccountPageMessage.SucceededSignOutAfterDeletion())
            .emitted(AccountPageEvents.DeletedAccount()),
        ),
      ),
  );
});

const changeForm = role("form", { name: "Change password" });

const changeButton = role("button", { name: "Change password" });

const typedChange = (s: AccountScene) =>
  s
    .type(label("Current password"), "old horse")
    .type(label("New password, at least 8 characters"), "new horse battery");

describe("changing the password", () => {
  it.effect("changes it from the current one, says every other device was signed out, and empties both fields", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .expect(Locator.attr("autocomplete", "username"))
          .toHaveValue("sam@example.com")
          .expect(label("Current password"))
          .toHaveAttributes({ type: "password", autocomplete: "current-password" })
          .expect(label("New password, at least 8 characters"))
          .toHaveAttributes({ type: "password", autocomplete: "new-password" })
          .expect(changeButton)
          .toHaveAttribute(ariaDisabled, "true")
          .pipe(typedChange)
          .expect(changeButton)
          .toHaveAttribute(ariaDisabled, false)
          .submit(changeForm)
          .expect(role("button", { name: "Changing..." }))
          .toHaveAttribute(ariaDisabled, "true")
          .expect(label("Current password"))
          .toBeDisabled()
          .resolve(AccountCommand.ChangePassword, AccountPageMessage.SucceededChangePassword())
          .expect(role("status"))
          .toHaveText("Your password is changed. Every other device was signed out.")
          .expect(label("Current password"))
          .toHaveValue("")
          .expect(label("New password, at least 8 characters"))
          .toHaveValue(""),
      ),
    ),
  );

  it.effect("keeps a new password shorter than 8 characters from being sent", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .type(label("Current password"), "old horse")
          .type(label("New password, at least 8 characters"), "short")
          .expect(changeButton)
          .toHaveAttribute(ariaDisabled, "true")
          .submit(changeForm)
          .expectNone(),
      ),
    ),
  );

  it.effect.each<readonly [Model.PasswordChangeProblem, string]>([
    [Model.PasswordChangeProblem.Wrong(), "That current password is not right."],
    [Model.PasswordChangeProblem.NoPassword(), "Your account has no password. You sign in with an email link."],
    [
      Model.PasswordChangeProblem.TooManyRequests(),
      "Too many attempts from this network. Wait a minute, then try again.",
    ],
    [Model.PasswordChangeProblem.Unavailable(), "We could not change your password. Try again in a moment."],
  ])("shows %o as %s and empties the current password", ([problem, shown]) =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(typedChange)
          .submit(changeForm)
          .resolve(AccountCommand.ChangePassword, AccountPageMessage.FailedChangePassword({ problem }))
          .expect(role("alert"))
          .toHaveText(shown)
          .expect(label("Current password"))
          .toHaveValue("")
          .expect(label("New password, at least 8 characters"))
          .toHaveValue("new horse battery"),
      ),
    ),
  );

  it.effect("hands the visitor to sign-in when the session ended before the change", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(signedIn)
          .pipe(typedChange)
          .submit(changeForm)
          .resolve(
            AccountCommand.ChangePassword,
            AccountPageMessage.FailedChangePassword({ problem: Model.PasswordChangeProblem.SignedOut() }),
          )
          .emitted(AccountPageEvents.LostSession()),
      ),
    ),
  );
});

const onTestHost =
  (
    route: Routes.ApplicationRoute,
    session: Partial<typeof AuthSessionModule.AuthSession.Service>,
    onboarding: Partial<typeof Onboarding.Service> = {},
  ) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(
      Layer.build(
        Layer.mergeAll(
          Layer.mock(AuthSessionModule.AuthSession, session),
          Layer.mock(Onboarding, onboarding),
          Router.memory({ routes: Routes.ApplicationRoute, url: Routes.ApplicationRoute.print(route) }),
        ).pipe(Layer.provideMerge(TestHost.layer())),
      ),
      (context) => Effect.provideContext(effect, context),
    );

const countedReads = (
  answer: (read: number) => Effect.Effect<Option.Option<string>, AuthSessionModule.AuthenticationUnavailable>,
) => {
  const reads = { count: 0 };

  const signedInEmail = Effect.suspend(() => {
    reads.count += 1;

    return answer(reads.count);
  });

  return { reads, signedInEmail };
};

const samSignedIn = Effect.succeedSome("sam@example.com");

describe("the account page on the test host", () => {
  it.effect("after a failed read, a signed-in Back to the reset link's address reads who is signed in again", () => {
    const { reads, signedInEmail } = countedReads((read) =>
      read === 1 ? AuthSessionModule.AuthenticationUnavailable.make({}) : samSignedIn,
    );

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(AccountPage, { userId, initialRoute: atAccount });

      yield* play.expect(Locator.text("We could not load your account details.")).toExist();

      const navigation = yield* Router.Router;

      yield* navigation.push(Routes.ApplicationRoute.ResetPassword());
      yield* play.expect(Locator.text("Signed in as sam@example.com")).toExist();
      yield* navigation.push(atAccount);
      yield* TestHost.settle;

      expect(reads.count).toBe(2);
    }).pipe(onTestHost(atAccount, { signedInEmail }));
  });

  it.effect(
    "a signed-in Back to the home, login or reset link's address neither reads who is signed in again nor changes the expired-link notice",
    () => {
      const { reads, signedInEmail } = countedReads(() => samSignedIn);

      return Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AccountPage, { userId, initialRoute: expiredLink });

        yield* play.expect(Locator.text("Signed in as sam@example.com")).toExist();
        yield* play.expect(holding(role("alert"), linkNotice)).toExist();

        const navigation = yield* Router.Router;

        yield* Effect.forEach(
          [
            Routes.ApplicationRoute.Home(),
            Routes.ApplicationRoute.Login(),
            Routes.ApplicationRoute.Login({ search: Routes.stopRemindersSearch(true) }),
            Routes.ApplicationRoute.ResetPassword(),
            atAccount,
          ],
          (route) => Effect.andThen(navigation.push(route), TestHost.settle),
          { concurrency: 1 },
        );

        yield* play.expect(holding(role("alert"), linkNotice)).toExist();

        expect(reads.count).toBe(1);
      }).pipe(onTestHost(expiredLink, { signedInEmail }));
    },
  );

  it.effect("coming back to /account while the read of who is signed in runs does not read again", () => {
    const { reads, signedInEmail } = countedReads(() => Effect.never);

    return Effect.gen(function* () {
      const play = yield* HtmlPlay.make(AccountPage, { userId, initialRoute: atAccount });

      yield* play.expect(Locator.text("Loading your account details...")).toExist();

      const navigation = yield* Router.Router;

      yield* Effect.forEach(
        [Routes.LoggedInRoute.Onboarding(), atAccount],
        (route) => Effect.andThen(navigation.push(route), TestHost.settle),
        { concurrency: 1 },
      );

      yield* play.expect(Locator.text("Loading your account details...")).toExist();

      expect(reads.count).toBe(1);
    }).pipe(onTestHost(atAccount, { signedInEmail }));
  });

  it.effect("a refused password returns focus to the password field", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(AccountPage, { userId, initialRoute: atAccount });

      yield* play.type(confirmation, "sam@example.com");
      yield* play.click(deleteButton);
      yield* play.expect(confirmHeading).toExist();
      yield* play.type(passwordField, "wrong horse");
      yield* play.click(confirmWithPassword);
      yield* play
        .expect(holding(role("alert"), "That password is not right. If you have no password, use the email link."))
        .toExist();
      yield* play.expect(passwordField).toBeFocused();
    }).pipe(
      onTestHost(
        atAccount,
        { signedInEmail: samSignedIn, signIn: () => AuthSessionModule.InvalidCredentials.make({}) },
        { deleteAccount: () => ReauthenticationRequired.make({}) },
      ),
    ),
  );
});
