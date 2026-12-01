import * as Option from "effect/Option";
import {
  Command,
  click,
  expect,
  expectOutMessage,
  given,
  label,
  role,
  scene,
  selector,
  submit,
  text,
  type,
} from "foldkit/scene";
import { modifyFields } from "foldkit/struct";
import { describe } from "vitest";

import { it } from "@effect/vitest";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";

import { redactPassword } from "../../../../domain/Password.ts";
import {
  ChangePassword,
  DeleteAccount,
  FocusPasswordField,
  LoadSignedInEmail,
  SendSignInLink,
  SignInAgain,
  SignOutAfterDeletion,
  WaitBeforeSendingLinkAgain,
} from "./command.ts";
import { AccountBlock, layer } from "./index.ts";
import { initModel } from "./init.ts";
import { Message } from "./message.ts";
import { Deletion, Identity, PasswordChangeProblem, PasswordProblem, Problem } from "./model.ts";
import { OutMessage } from "./outMessage.ts";

const subject = { block: AccountBlock, layer };

const userId = UserId.make("u-sam");

const sentId = ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

const secondId = ClientCommandId.make("u-sam:1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d");

const signedIn = modifyFields(initModel(userId), {
  identity: () => Identity.Loaded({ email: "sam@example.com" }),
});

const confirmation = label("To confirm, type your email address, sam@example.com");

const deleteButton = role("button", { name: "Delete my account" });

const firstSend = DeleteAccount({ userId, resend: Option.none() });

const failed = (problem: Problem) => Message.FailedDeleteAccount({ problem, commandId: sentId });

/** The delete form, or the confirmation that stands in for it; the change-password form above them is another. */
const accountForm = role("form", { name: /^(Delete my account|Confirm it's you)$/u });

const confirmed = [type(confirmation, "sam@example.com"), submit(accountForm)] as const;

const confirmHeading = role("heading", { name: "Confirm it's you" });

const passwordField = label("Password");

const confirmWithPassword = role("button", { name: "Confirm with password" });

const sendLink = role("button", { name: "Email me a sign-in link" });

const sendAgain = role("button", { name: "Send again" });

const cancel = role("button", { name: "Cancel" });

const tookTooLong = "That took longer than 10 minutes. Sign in again to confirm.";

const focusedPassword = Command.resolve(FocusPasswordField, Message.CompletedFocusPasswordField());

const askedToConfirm = [
  ...confirmed,
  Command.resolve(DeleteAccount, failed(Problem.ReauthenticationRequired())),
  Command.resolve(FocusPasswordField, Message.CompletedFocusPasswordField()),
] as const;

const signInAgain = SignInAgain({
  commandId: sentId,
  email: "sam@example.com",
  password: redactPassword("correct horse"),
});

describe("account view", () => {
  it.effect("shows who is signed in and keeps deletion closed until the client's own email address is typed", () =>
    scene(
      subject,
      given(signedIn),
      expect(text("Signed in as sam@example.com")).toExist(),
      expect(deleteButton).toBeDisabled(),
      type(confirmation, "delete"),
      expect(deleteButton).toBeDisabled(),
      submit(accountForm),
      Command.expectNone(),
      type(confirmation, "sam@example.co"),
      expect(deleteButton).toBeDisabled(),
      type(confirmation, "sam@example.com.mt"),
      expect(deleteButton).toBeDisabled(),
      type(confirmation, " Sam@Example.COM "),
      expect(deleteButton).not.toBeDisabled(),
      submit(accountForm),
      Command.expectExact(firstSend),
      expect(role("button", { name: "Deleting..." })).toBeDisabled(),
      Command.resolve(DeleteAccount, Message.SucceededDeleteAccount()),
      Command.resolve(SignOutAfterDeletion, Message.SucceededSignOutAfterDeletion()),
    ),
  );

  it.effect("a deletion that commits signs out on this device, then reports the account deleted", () =>
    scene(
      subject,
      given(signedIn),
      ...confirmed,
      Command.resolve(DeleteAccount, Message.SucceededDeleteAccount()),
      Command.expectExact(SignOutAfterDeletion),
      expect(role("button", { name: "Signing out..." })).toBeDisabled(),
      Command.resolve(SignOutAfterDeletion, Message.SucceededSignOutAfterDeletion()),
      expectOutMessage(OutMessage.DeletedAccount()),
    ),
  );

  it.effect("a sign-out that fails after the deletion says so and signs out again on retry", () =>
    scene(
      subject,
      given(signedIn),
      ...confirmed,
      Command.resolve(DeleteAccount, Message.SucceededDeleteAccount()),
      Command.resolve(SignOutAfterDeletion, Message.FailedSignOutAfterDeletion()),
      expect(role("alert")).toContainText(
        "Your account is being deleted, but we could not sign you out on this device.",
      ),
      expect(deleteButton).toBeDisabled(),
      click(role("button", { name: "Try again" })),
      Command.expectExact(SignOutAfterDeletion),
      Command.resolve(SignOutAfterDeletion, Message.SucceededSignOutAfterDeletion()),
      expectOutMessage(OutMessage.DeletedAccount()),
    ),
  );

  it.effect("a lost reply says the deletion is unconfirmed, and the retry resends under the same id", () =>
    scene(
      subject,
      given(signedIn),
      ...confirmed,
      Command.resolve(DeleteAccount, failed(Problem.Unavailable())),
      expect(role("alert")).toContainText("We could not confirm that your account was deleted. Try again in a moment."),
      expect(deleteButton).not.toBeDisabled(),
      submit(accountForm),
      Command.expectExact(DeleteAccount({ userId, resend: Option.some(sentId) })),
      Command.resolve(DeleteAccount, Message.SucceededDeleteAccount()),
      Command.resolve(SignOutAfterDeletion, Message.SucceededSignOutAfterDeletion()),
    ),
  );

  it.effect("a resend refused for a lost session reads the deletion as landed, signs out and reports it deleted", () =>
    scene(
      subject,
      given(signedIn),
      ...confirmed,
      Command.resolve(DeleteAccount, failed(Problem.Unavailable())),
      submit(accountForm),
      Command.expectExact(DeleteAccount({ userId, resend: Option.some(sentId) })),
      expect(role("button", { name: "Deleting..." })).toBeDisabled(),
      Command.resolve(DeleteAccount, failed(Problem.SignedOut())),
      Command.expectExact(SignOutAfterDeletion),
      Command.resolve(SignOutAfterDeletion, Message.SucceededSignOutAfterDeletion()),
      expectOutMessage(OutMessage.DeletedAccount()),
    ),
  );

  it.effect("a resend that is lost again stays unconfirmed under the same id", () =>
    scene(
      subject,
      given(signedIn),
      ...confirmed,
      Command.resolve(DeleteAccount, failed(Problem.Unavailable())),
      submit(accountForm),
      Command.resolve(DeleteAccount, failed(Problem.Unavailable())),
      expect(role("alert")).toContainText("We could not confirm that your account was deleted. Try again in a moment."),
      submit(accountForm),
      Command.expectExact(DeleteAccount({ userId, resend: Option.some(sentId) })),
      Command.resolve(DeleteAccount, failed(Problem.SignedOut())),
      Command.resolve(SignOutAfterDeletion, Message.SucceededSignOutAfterDeletion()),
      expectOutMessage(OutMessage.DeletedAccount()),
    ),
  );

  it.effect("a refused deletion shows why and keeps the account page", () =>
    scene(
      subject,
      given(signedIn),
      ...confirmed,
      Command.resolve(DeleteAccount, failed(Problem.Forbidden())),
      expect(role("alert")).toContainText("This account cannot be deleted here."),
      expect(role("heading", { name: "Your account" })).toExist(),
      submit(accountForm),
      Command.expectExact(firstSend),
      Command.resolve(DeleteAccount, failed(Problem.Forbidden())),
    ),
  );

  it.effect("a deletion refused for a lost session hands the visitor to sign-in", () =>
    scene(
      subject,
      given(signedIn),
      ...confirmed,
      Command.resolve(DeleteAccount, failed(Problem.SignedOut())),
      expectOutMessage(OutMessage.LostSession()),
    ),
  );

  it.effect("keeps deletion closed while it cannot read who is signed in, and reads it again on retry", () =>
    scene(
      subject,
      given(modifyFields(initModel(userId), { identity: () => Identity.Unavailable() })),
      expect(text("We could not load your account details.")).toExist(),
      expect(confirmation).not.toExist(),
      expect(deleteButton).not.toExist(),
      click(role("button", { name: "Try again" })),
      Command.expectExact(LoadSignedInEmail),
      Command.resolve(
        LoadSignedInEmail,
        Message.SucceededLoadSignedInEmail({ maybeEmail: Option.some("sam@example.com") }),
      ),
      expect(text("Signed in as sam@example.com")).toExist(),
      expect(deleteButton).toBeDisabled(),
    ),
  );
});

describe("confirming it's you before a deletion", () => {
  it.effect("a deletion refused for an old sign-in asks the client to confirm it's you, with both ways offered", () =>
    scene(
      subject,
      given(signedIn),
      ...confirmed,
      Command.resolve(DeleteAccount, failed(Problem.ReauthenticationRequired())),
      Command.expectExact(FocusPasswordField),
      Command.resolve(FocusPasswordField, Message.CompletedFocusPasswordField()),
      expect(confirmHeading).toExist(),
      expect(
        text(
          "To delete your account, sign in again first. This stops someone who has your device or session from deleting it.",
        ),
      ).toExist(),
      expect(passwordField).toHaveAttr("type", "password"),
      expect(passwordField).toHaveAttr("autocomplete", "current-password"),
      expect(selector('input[autocomplete="username"]')).toHaveValue("sam@example.com"),
      expect(confirmWithPassword).toBeDisabled(),
      expect(sendLink).not.toBeDisabled(),
      expect(deleteButton).not.toExist(),
      expect(role("alert")).not.toExist(),
    ),
  );

  it.effect("a correct password signs in again, then resends the deletion under the id it was refused under", () =>
    scene(
      subject,
      given(signedIn),
      ...askedToConfirm,
      type(passwordField, "correct horse"),
      expect(confirmWithPassword).not.toBeDisabled(),
      submit(accountForm),
      Command.expectExact(signInAgain),
      expect(role("button", { name: "Checking..." })).toBeDisabled(),
      expect(sendLink).toBeDisabled(),
      Command.resolve(SignInAgain, Message.SucceededSignInAgain({ commandId: sentId })),
      Command.expectExact(DeleteAccount({ userId, resend: Option.some(sentId) })),
      expect(role("button", { name: "Deleting..." })).toBeDisabled(),
      expect(confirmHeading).not.toExist(),
      Command.resolve(DeleteAccount, Message.SucceededDeleteAccount()),
      Command.expectExact(SignOutAfterDeletion),
      Command.resolve(SignOutAfterDeletion, Message.SucceededSignOutAfterDeletion()),
      expectOutMessage(OutMessage.DeletedAccount()),
    ),
  );

  it.effect("a wrong password says so, empties the field and lets the client try again", () =>
    scene(
      subject,
      given(signedIn),
      ...askedToConfirm,
      type(passwordField, "wrong horse"),
      submit(accountForm),
      Command.resolve(SignInAgain, Message.FailedSignInAgain({ commandId: sentId, problem: PasswordProblem.Wrong() })),
      Command.expectExact(FocusPasswordField),
      focusedPassword,
      expect(role("alert")).toContainText("That password is not right. If you have no password, use the email link."),
      expect(passwordField).toHaveValue(""),
      expect(confirmHeading).toExist(),
      type(passwordField, "correct horse"),
      submit(accountForm),
      Command.expectExact(signInAgain),
      Command.resolve(
        SignInAgain,
        Message.FailedSignInAgain({ commandId: sentId, problem: PasswordProblem.Unchecked() }),
      ),
      Command.expectExact(FocusPasswordField),
      focusedPassword,
      expect(role("alert")).toContainText("We could not check your password. Try again in a moment."),
    ),
  );

  it.effect("the email link action sends a sign-in link back to the account page and says where it went", () =>
    scene(
      subject,
      given(signedIn),
      ...askedToConfirm,
      click(sendLink),
      Command.expectExact(SendSignInLink({ commandId: sentId, email: "sam@example.com" })),
      expect(role("button", { name: "Sending..." })).toBeDisabled(),
      Command.resolve(SendSignInLink, Message.SucceededSendSignInLink({ commandId: sentId })),
      Command.expectExact(WaitBeforeSendingLinkAgain),
      expect(role("status")).toContainText(
        "We sent a sign-in link to sam@example.com. Open it within 5 minutes, on this device. It brings you back here.",
      ),
      expect(sendAgain).toBeDisabled(),
      expect(confirmWithPassword).toBeDisabled(),
      expect(confirmHeading).toExist(),
      Command.resolve(WaitBeforeSendingLinkAgain, Message.CompletedWaitBeforeSendingLinkAgain({ commandId: sentId })),
      expect(sendAgain).not.toBeDisabled(),
      expect(role("status")).toContainText("We sent a sign-in link to sam@example.com."),
      click(sendAgain),
      Command.expectExact(SendSignInLink({ commandId: sentId, email: "sam@example.com" })),
      Command.resolve(SendSignInLink, Message.SucceededSendSignInLink({ commandId: sentId })),
      Command.expectExact(WaitBeforeSendingLinkAgain),
      expect(sendAgain).toBeDisabled(),
      Command.resolve(WaitBeforeSendingLinkAgain, Message.CompletedWaitBeforeSendingLinkAgain({ commandId: sentId })),
    ),
  );

  it.effect("a refused password keeps a sent link waiting, and the link button says Send again until it is sent", () =>
    scene(
      subject,
      given(signedIn),
      ...askedToConfirm,
      click(sendLink),
      Command.resolve(SendSignInLink, Message.SucceededSendSignInLink({ commandId: sentId })),
      Command.keepPending(WaitBeforeSendingLinkAgain),
      type(passwordField, "wrong horse"),
      submit(accountForm),
      Command.expectExact(
        WaitBeforeSendingLinkAgain,
        SignInAgain({ commandId: sentId, email: "sam@example.com", password: redactPassword("wrong horse") }),
      ),
      Command.resolve(SignInAgain, Message.FailedSignInAgain({ commandId: sentId, problem: PasswordProblem.Wrong() })),
      focusedPassword,
      expect(role("alert")).toContainText("That password is not right."),
      expect(sendAgain).toBeDisabled(),
      Command.resolve(WaitBeforeSendingLinkAgain, Message.CompletedWaitBeforeSendingLinkAgain({ commandId: sentId })),
      expect(role("alert")).toContainText("That password is not right."),
      expect(sendAgain).not.toBeDisabled(),
    ),
  );

  it.effect("the password stays open while a sent link waits to be sent again", () =>
    scene(
      subject,
      given(signedIn),
      ...askedToConfirm,
      click(sendLink),
      Command.resolve(SendSignInLink, Message.SucceededSendSignInLink({ commandId: sentId })),
      Command.keepPending(WaitBeforeSendingLinkAgain),
      type(passwordField, "correct horse"),
      submit(accountForm),
      Command.expectExact(WaitBeforeSendingLinkAgain, signInAgain),
      Command.resolve(SignInAgain, Message.SucceededSignInAgain({ commandId: sentId })),
      Command.resolve(WaitBeforeSendingLinkAgain, Message.CompletedWaitBeforeSendingLinkAgain({ commandId: sentId })),
      Command.expectExact(DeleteAccount({ userId, resend: Option.some(sentId) })),
      expect(role("button", { name: "Deleting..." })).toBeDisabled(),
      Command.resolve(DeleteAccount, Message.SucceededDeleteAccount()),
      Command.resolve(SignOutAfterDeletion, Message.SucceededSignOutAfterDeletion()),
    ),
  );

  it.effect("a link that could not be sent says so and can be sent again", () =>
    scene(
      subject,
      given(signedIn),
      ...askedToConfirm,
      click(sendLink),
      Command.resolve(SendSignInLink, Message.FailedSendSignInLink({ commandId: sentId })),
      expect(role("alert")).toContainText("We could not send the link. Try again in a moment."),
      click(sendLink),
      Command.expectExact(SendSignInLink({ commandId: sentId, email: "sam@example.com" })),
      Command.resolve(SendSignInLink, Message.SucceededSendSignInLink({ commandId: sentId })),
      Command.resolve(WaitBeforeSendingLinkAgain, Message.CompletedWaitBeforeSendingLinkAgain({ commandId: sentId })),
    ),
  );

  it.effect("a resend after signing in again whose reply is lost stays unconfirmed under the same id", () =>
    scene(
      subject,
      given(signedIn),
      ...askedToConfirm,
      type(passwordField, "correct horse"),
      submit(accountForm),
      Command.resolve(SignInAgain, Message.SucceededSignInAgain({ commandId: sentId })),
      Command.resolve(DeleteAccount, failed(Problem.Unavailable())),
      expect(role("alert")).toContainText("We could not confirm that your account was deleted. Try again in a moment."),
      expect(deleteButton).not.toBeDisabled(),
      submit(accountForm),
      Command.expectExact(DeleteAccount({ userId, resend: Option.some(sentId) })),
      Command.resolve(DeleteAccount, Message.SucceededDeleteAccount()),
      Command.resolve(SignOutAfterDeletion, Message.SucceededSignOutAfterDeletion()),
    ),
  );

  it.effect("an unverified address says a verification mail went out", () =>
    scene(
      subject,
      given(signedIn),
      ...askedToConfirm,
      type(passwordField, "correct horse"),
      submit(accountForm),
      Command.resolve(
        SignInAgain,
        Message.FailedSignInAgain({ commandId: sentId, problem: PasswordProblem.Unverified() }),
      ),
      focusedPassword,
      expect(role("alert")).toContainText("Verify your email first. We sent you a new link."),
    ),
  );

  it.effect(
    "cancel returns to the delete form with the typed address cleared, and the next deletion gets a new id",
    () =>
      scene(
        subject,
        given(signedIn),
        ...askedToConfirm,
        type(passwordField, "correct horse"),
        click(cancel),
        expect(confirmHeading).not.toExist(),
        expect(confirmation).toHaveValue(""),
        expect(deleteButton).toBeDisabled(),
        ...confirmed,
        Command.expectExact(firstSend),
        Command.resolve(DeleteAccount, failed(Problem.ReauthenticationRequired())),
        focusedPassword,
        expect(passwordField).toHaveValue(""),
      ),
  );

  it.effect("a password check still running when the client cancels does not act on the delete form", () =>
    scene(
      subject,
      given(signedIn),
      ...askedToConfirm,
      type(passwordField, "correct horse"),
      submit(accountForm),
      Command.keepPending(SignInAgain),
      click(cancel),
      Command.resolve(SignInAgain, Message.SucceededSignInAgain({ commandId: sentId })),
      Command.expectNone(),
      expect(confirmHeading).not.toExist(),
      expect(confirmation).toHaveValue(""),
      expect(deleteButton).toBeDisabled(),
    ),
  );

  it.effect("a password reply from before a cancel neither deletes nor refuses on the next confirmation", () =>
    scene(
      subject,
      given(signedIn),
      ...askedToConfirm,
      type(passwordField, "correct horse"),
      submit(accountForm),
      Command.keepPending(SignInAgain),
      click(cancel),
      ...confirmed,
      Command.resolve(
        DeleteAccount,
        Message.FailedDeleteAccount({ problem: Problem.ReauthenticationRequired(), commandId: secondId }),
      ),
      focusedPassword,
      Command.resolve(SignInAgain, Message.SucceededSignInAgain({ commandId: sentId })),
      Command.expectNone(),
      expect(confirmHeading).toExist(),
      expect(role("alert")).not.toExist(),
      expect(confirmWithPassword).toBeDisabled(),
    ),
  );

  it.effect("a refused password from before a cancel does not show on the next confirmation", () =>
    scene(
      subject,
      given(signedIn),
      ...askedToConfirm,
      type(passwordField, "wrong horse"),
      submit(accountForm),
      Command.keepPending(SignInAgain),
      click(cancel),
      ...confirmed,
      Command.resolve(
        DeleteAccount,
        Message.FailedDeleteAccount({ problem: Problem.ReauthenticationRequired(), commandId: secondId }),
      ),
      focusedPassword,
      Command.resolve(SignInAgain, Message.FailedSignInAgain({ commandId: sentId, problem: PasswordProblem.Wrong() })),
      Command.expectNone(),
      expect(role("alert")).not.toExist(),
    ),
  );

  it.effect("a link's wait from before a cancel does not reopen Send again for the next link", () =>
    scene(
      subject,
      given(signedIn),
      ...askedToConfirm,
      click(sendLink),
      Command.resolve(SendSignInLink, Message.SucceededSendSignInLink({ commandId: sentId })),
      Command.keepPending(WaitBeforeSendingLinkAgain),
      click(cancel),
      ...confirmed,
      Command.resolve(
        DeleteAccount,
        Message.FailedDeleteAccount({ problem: Problem.ReauthenticationRequired(), commandId: secondId }),
      ),
      focusedPassword,
      click(sendLink),
      Command.resolve(SendSignInLink, Message.SucceededSendSignInLink({ commandId: secondId })),
      Command.keepPending(WaitBeforeSendingLinkAgain({ commandId: secondId })),
      expect(sendAgain).toBeDisabled(),
      Command.resolve(
        WaitBeforeSendingLinkAgain({ commandId: sentId }),
        Message.CompletedWaitBeforeSendingLinkAgain({ commandId: sentId }),
      ),
      expect(sendAgain).toBeDisabled(),
      Command.resolve(
        WaitBeforeSendingLinkAgain({ commandId: secondId }),
        Message.CompletedWaitBeforeSendingLinkAgain({ commandId: secondId }),
      ),
      expect(sendAgain).not.toBeDisabled(),
    ),
  );

  it.effect("cancel after a sent link returns to the delete form, and the link's wait no longer acts", () =>
    scene(
      subject,
      given(signedIn),
      ...askedToConfirm,
      click(sendLink),
      Command.resolve(SendSignInLink, Message.SucceededSendSignInLink({ commandId: sentId })),
      Command.keepPending(WaitBeforeSendingLinkAgain),
      click(cancel),
      expect(confirmHeading).not.toExist(),
      expect(role("status")).not.toExist(),
      expect(confirmation).toHaveValue(""),
      Command.resolve(WaitBeforeSendingLinkAgain, Message.CompletedWaitBeforeSendingLinkAgain({ commandId: sentId })),
      expect(confirmHeading).not.toExist(),
      expect(deleteButton).toBeDisabled(),
    ),
  );

  it.effect("a deletion refused again after signing in says it took too long and asks again", () =>
    scene(
      subject,
      given(signedIn),
      ...askedToConfirm,
      expect(text(tookTooLong)).not.toExist(),
      type(passwordField, "correct horse"),
      submit(accountForm),
      Command.resolve(SignInAgain, Message.SucceededSignInAgain({ commandId: sentId })),
      Command.resolve(DeleteAccount, failed(Problem.ReauthenticationRequired())),
      focusedPassword,
      expect(confirmHeading).toExist(),
      expect(role("alert")).toContainText(tookTooLong),
      expect(passwordField).toHaveValue(""),
      type(passwordField, "correct horse"),
      expect(confirmWithPassword).not.toBeDisabled(),
      submit(accountForm),
      Command.expectExact(signInAgain),
      Command.resolve(SignInAgain, Message.SucceededSignInAgain({ commandId: sentId })),
      Command.expectExact(DeleteAccount({ userId, resend: Option.some(sentId) })),
      Command.resolve(DeleteAccount, Message.SucceededDeleteAccount()),
      Command.resolve(SignOutAfterDeletion, Message.SucceededSignOutAfterDeletion()),
    ),
  );

  it.effect("a resend refused for an old sign-in says it took too long", () =>
    scene(
      subject,
      given(signedIn),
      ...confirmed,
      Command.resolve(DeleteAccount, failed(Problem.Unavailable())),
      submit(accountForm),
      Command.resolve(DeleteAccount, failed(Problem.ReauthenticationRequired())),
      focusedPassword,
      expect(confirmHeading).toExist(),
      expect(role("alert")).toContainText(tookTooLong),
    ),
  );

  it.effect(
    "a sign-in link that expired or was already used says so on the delete form until a deletion goes out",
    () =>
      scene(
        subject,
        given(modifyFields(signedIn, { deletion: () => Deletion.LinkExpired() })),
        expect(role("alert")).toContainText(
          "That sign-in link has expired or was already used. To delete your account, type your email address again.",
        ),
        expect(deleteButton).toBeDisabled(),
        ...confirmed,
        Command.expectExact(firstSend),
        expect(role("alert")).not.toExist(),
        Command.resolve(DeleteAccount, failed(Problem.ReauthenticationRequired())),
        focusedPassword,
        expect(confirmHeading).toExist(),
        expect(text(tookTooLong)).not.toExist(),
      ),
  );
});

const changeForm = role("form", { name: "Change password" });

const changeButton = role("button", { name: "Change password" });

const typedChange = [
  type(label("Current password"), "old horse"),
  type(label("New password, at least 8 characters"), "new horse battery"),
] as const;

describe("changing the password", () => {
  it.effect("changes it from the current one, says every other device was signed out, and empties both fields", () =>
    scene(
      subject,
      given(signedIn),
      expect(changeButton).toBeDisabled(),
      ...typedChange,
      expect(changeButton).toBeEnabled(),
      submit(changeForm),
      expect(role("button", { name: "Changing..." })).toBeDisabled(),
      expect(label("Current password")).toBeDisabled(),
      Command.resolve(ChangePassword, Message.SucceededChangePassword()),
      expect(role("status")).toHaveText("Your password is changed. Every other device was signed out."),
      expect(label("Current password")).toHaveValue(""),
      expect(label("New password, at least 8 characters")).toHaveValue(""),
    ),
  );

  it.effect("keeps a new password shorter than 8 characters from being sent", () =>
    scene(
      subject,
      given(signedIn),
      type(label("Current password"), "old horse"),
      type(label("New password, at least 8 characters"), "short"),
      expect(changeButton).toBeDisabled(),
      submit(changeForm),
      Command.expectNone(),
    ),
  );

  it.effect.each<readonly [PasswordChangeProblem, string]>([
    [PasswordChangeProblem.Wrong(), "That current password is not right."],
    [PasswordChangeProblem.NoPassword(), "Your account has no password. You sign in with an email link."],
    [PasswordChangeProblem.TooManyRequests(), "Too many attempts from this network. Wait a minute, then try again."],
    [PasswordChangeProblem.Unavailable(), "We could not change your password. Try again in a moment."],
  ])("shows %o as %s and empties the current password", ([problem, shown]) =>
    scene(
      subject,
      given(signedIn),
      ...typedChange,
      submit(changeForm),
      Command.resolve(ChangePassword, Message.FailedChangePassword({ problem })),
      expect(role("alert")).toHaveText(shown),
      expect(label("Current password")).toHaveValue(""),
      expect(label("New password, at least 8 characters")).toHaveValue("new horse battery"),
    ),
  );

  it.effect("hands the visitor to sign-in when the session ended before the change", () =>
    scene(
      subject,
      given(signedIn),
      ...typedChange,
      submit(changeForm),
      Command.resolve(ChangePassword, Message.FailedChangePassword({ problem: PasswordChangeProblem.SignedOut() })),
      expectOutMessage(OutMessage.LostSession()),
    ),
  );
});
