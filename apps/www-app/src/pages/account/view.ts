import { clsx } from "clsx";
import * as Redacted from "effect/Redacted";

import type * as Html from "@effect/ui/html/Html";
import type * as Renderer from "@effect/ui/Renderer";

import { Button } from "@pourover/ui-www/Button";
import { Input } from "@pourover/ui-www/Input";

import { MINIMUM_PASSWORD_LENGTH, redactPassword } from "../../domain/Password.ts";
import { PASSWORD_FIELD_ID, PasswordField } from "./command.ts";
import { AccountPageMessage } from "./message.ts";
import {
  type AccountPageModel,
  Deletion,
  Identity,
  PasswordChange,
  PasswordChangeProblem,
  PasswordProblem,
  Reauthentication,
  SignInLink,
  canChangePassword,
  canDelete,
  canSendSignInLink,
  canSignInAgain,
} from "./model.ts";

type H = Html.H<AccountPageMessage>;

const identityText = (identity: Identity): string =>
  Identity.match(identity, {
    NotLoaded: () => "Loading your account details...",
    Loading: () => "Loading your account details...",
    Loaded: ({ email }) => `Signed in as ${email}`,
    Unavailable: () => "We could not load your account details.",
  });

const deleteLabel = (deletion: Deletion): string =>
  Deletion.match(deletion, {
    Idle: () => "Delete my account",
    LinkExpired: () => "Delete my account",
    Deleting: () => "Deleting...",
    DeletingAfterSignIn: () => "Deleting...",
    Resending: () => "Deleting...",
    Refused: () => "Delete my account",
    Unconfirmed: () => "Delete my account",
    Reauthenticating: () => "Delete my account",
    SigningOut: () => "Signing out...",
    SignOutFailed: () => "Delete my account",
  });

const inputClass = (focusRing: string) =>
  clsx("w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2", focusRing);

const buttonClass = (isEnabled: boolean, enabledClass: string) =>
  clsx(
    "w-full py-3 font-medium rounded-lg transition",
    isEnabled ? `${enabledClass} cursor-pointer` : "bg-gray-300 text-gray-600 cursor-not-allowed",
  );

const Alert = (h: H, text: string, retry?: AccountPageMessage) =>
  h.div
    .attr("role", "alert")
    .class(
      "mb-6 p-3 border rounded-lg text-sm bg-red-50 border-red-200 text-red-700 flex justify-between items-center gap-4",
    )
    .children(h.p.children(text), retry === undefined ? null : RetryButton(h, retry));

const Status = (h: H, text: string) =>
  h.div
    .attr("role", "status")
    .class("mb-6 p-3 border rounded-lg text-sm bg-blue-50 border-blue-200 text-blue-700")
    .children(text);

const RetryButton = (h: H, message: AccountPageMessage) =>
  h.button
    .attr("type", "button")
    .on("click", message)
    .class("font-medium underline cursor-pointer")
    .children("Try again");

const IdentityView = (h: H, identity: Identity) =>
  Identity.guards.Unavailable(identity)
    ? Alert(h, identityText(identity), AccountPageMessage.ClickedRetryLoadSignedInEmail())
    : h.p.class("text-gray-600 mb-8 break-words").children(identityText(identity));

const DeletionNotice = (h: H, deletion: Deletion) =>
  Deletion.match(deletion, {
    Idle: () => null,
    LinkExpired: () =>
      Alert(
        h,
        "That sign-in link has expired or was already used. To delete your account, type your email address again.",
      ),
    Deleting: () => null,
    DeletingAfterSignIn: () => null,
    Resending: () => null,
    Refused: () => Alert(h, "This account cannot be deleted here."),
    Unconfirmed: () => Alert(h, "We could not confirm that your account was deleted. Try again in a moment."),
    Reauthenticating: () => null,
    SigningOut: () => null,
    SignOutFailed: () =>
      Alert(
        h,
        "Your account is being deleted, but we could not sign you out on this device.",
        AccountPageMessage.ClickedRetrySignOut(),
      ),
  });

const ConfirmationField = (h: H, model: AccountPageModel, email: string) => {
  const input = Input(h, {
    id: "delete-confirmation",
    value: model.confirmation,
    onInput: (value) => AccountPageMessage.ChangedConfirmation({ value }),
  });

  return h.div.children(
    input
      .label(h.label)
      .class("block text-sm font-medium text-gray-700 mb-1 break-words")
      .children(`To confirm, type your email address, ${email}`),
    input.input.attr("autocomplete", "off").attr("spellcheck", "false").class(inputClass("focus:ring-red-500")),
  );
};

const DeleteButton = (h: H, model: AccountPageModel) => {
  const isEnabled = canDelete(model);

  return Button(h, { isDisabled: !isEnabled, type: "submit" })
    .class(buttonClass(isEnabled, "bg-red-600 text-white hover:bg-red-700"))
    .children(deleteLabel(model.deletion));
};

const DeletionForm = (h: H, model: AccountPageModel) =>
  Identity.guards.Loaded(model.identity)
    ? h.form
        .class("space-y-6")
        .attr("aria-label", "Delete my account")
        .on("submit", AccountPageMessage.SubmittedDeletion())
        .children(ConfirmationField(h, model, model.identity.email), DeleteButton(h, model))
    : null;

const DeleteSection = (h: H, model: AccountPageModel) =>
  h.section
    .attr("aria-labelledby", "delete-account-heading")
    .children(
      h.h2
        .attr("id", "delete-account-heading")
        .class("text-xl font-semibold text-gray-800 mb-3")
        .children("Delete my account"),
      h.p
        .class("text-gray-600 mb-6")
        .children(
          "Deleting your account is permanent. It removes your onboarding profile and your sign-in account, and it cannot be undone.",
        ),
      DeletionNotice(h, model.deletion),
      DeletionForm(h, model),
    );

const LinkSent = (h: H, email: string) =>
  Status(h, `We sent a sign-in link to ${email}. Open it within 5 minutes, on this device. It brings you back here.`);

const ReauthenticationNotice = (h: H, reauthentication: Reauthentication, email: string) =>
  Reauthentication.match(reauthentication, {
    Asked: () => null,
    TookTooLong: () => Alert(h, "That took longer than 10 minutes. Sign in again to confirm."),
    CheckingPassword: () => null,
    RefusedPassword: ({ problem }) =>
      Alert(
        h,
        PasswordProblem.match(problem, {
          Wrong: () => "That password is not right. If you have no password, use the email link.",
          Unverified: () => "Verify your email first. We sent you a new link.",
          Unchecked: () => "We could not check your password. Try again in a moment.",
        }),
      ),
    SendingLink: () => null,
    SentLink: () => LinkSent(h, email),
    LinkNotSent: () => Alert(h, "We could not send the link. Try again in a moment."),
  });

type SecretFieldConfig = Readonly<{
  id: string;
  ref?: Renderer.Ref<HTMLInputElement>;
  label: string;
  value: string;
  autocomplete: "current-password" | "new-password";
  isDisabled: boolean;
  onInput: (value: string) => AccountPageMessage;
}>;

const SecretField = (h: H, { id, ref, label, value, autocomplete, isDisabled, onInput }: SecretFieldConfig) => {
  const input = Input(h, { id, type: "password", value, isDisabled, onInput });
  const field = input.input.attr("autocomplete", autocomplete).class(inputClass("focus:ring-blue-500"));

  return h.div.children(
    input.label(h.label).class("block text-sm font-medium text-gray-700 mb-1").children(label),
    ref === undefined ? field : field.ref(ref),
  );
};

const ConfirmButton = (h: H, model: AccountPageModel, isChecking: boolean) => {
  const isEnabled = canSignInAgain(model);

  return Button(h, { isDisabled: !isEnabled, type: "submit" })
    .class(buttonClass(isEnabled, "bg-blue-600 text-white hover:bg-blue-700"))
    .children(isChecking ? "Checking..." : "Confirm with password");
};

const UsernameField = (h: H, email: string) =>
  h.input
    .attr("type", "text")
    .attr("name", "username")
    .attr("autocomplete", "username")
    .value(email)
    .attr("hidden", "");

const sendLinkLabel = (reauthentication: Reauthentication, link: SignInLink): string =>
  Reauthentication.guards.SendingLink(reauthentication)
    ? "Sending..."
    : SignInLink.match(link, {
        NotSent: () => "Email me a sign-in link",
        CoolingDown: () => "Send again",
        Resendable: () => "Send again",
      });

const CancelButton = (h: H) =>
  Button(h, { onClick: AccountPageMessage.ClickedCancelReauthentication() })
    .class("w-full mt-4 py-2 font-medium text-gray-600 hover:text-gray-800 cursor-pointer")
    .children("Cancel");

const SendLinkButton = (h: H, model: AccountPageModel, reauthentication: Reauthentication, link: SignInLink) => {
  const isEnabled = canSendSignInLink(model);

  return Button(h, { isDisabled: !isEnabled, onClick: AccountPageMessage.ClickedSendSignInLink() })
    .class(buttonClass(isEnabled, "bg-white text-blue-700 border border-blue-600 hover:bg-blue-50"))
    .children(sendLinkLabel(reauthentication, link));
};

const ConfirmSection = (
  h: H,
  model: AccountPageModel,
  reauthentication: Reauthentication,
  link: SignInLink,
  email: string,
) => {
  const isChecking = Reauthentication.guards.CheckingPassword(reauthentication);

  return h.section.attr("aria-labelledby", "confirm-identity-heading").children(
    h.h2
      .attr("id", "confirm-identity-heading")
      .class("text-xl font-semibold text-gray-800 mb-3")
      .children("Confirm it's you"),
    h.p
      .class("text-gray-600 mb-6")
      .children(
        "To delete your account, sign in again first. This stops someone who has your device or session from deleting it.",
      ),
    ReauthenticationNotice(h, reauthentication, email),
    h.form
      .class("space-y-6")
      .attr("aria-label", "Confirm it's you")
      .on("submit", AccountPageMessage.SubmittedPassword())
      .children(
        UsernameField(h, email),
        SecretField(h, {
          id: PASSWORD_FIELD_ID,
          ref: PasswordField,
          label: "Password",
          value: Redacted.value(model.password),
          autocomplete: "current-password",
          isDisabled: isChecking,
          onInput: (value) => AccountPageMessage.ChangedPassword({ value: redactPassword(value) }),
        }),
        ConfirmButton(h, model, isChecking),
      ),
    h.p.class("my-4 text-center text-sm text-gray-500").children("or"),
    SendLinkButton(h, model, reauthentication, link),
    CancelButton(h),
  );
};

const PasswordChangeNotice = (h: H, passwordChange: PasswordChange) =>
  PasswordChange.match(passwordChange, {
    Idle: () => null,
    Changing: () => null,
    Changed: () => Status(h, "Your password is changed. Every other device was signed out."),
    Failed: ({ problem }) =>
      Alert(
        h,
        PasswordChangeProblem.match(problem, {
          Wrong: () => "That current password is not right.",
          NoPassword: () => "Your account has no password. You sign in with an email link.",
          Rejected: () => `Choose a new password of ${MINIMUM_PASSWORD_LENGTH} to 128 characters.`,
          TooManyRequests: () => "Too many attempts from this network. Wait a minute, then try again.",
          SignedOut: () => "Your session has ended. Sign in again.",
          Unavailable: () => "We could not change your password. Try again in a moment.",
        }),
      ),
  });

const ChangePasswordSection = (h: H, model: AccountPageModel, email: string) => {
  const isChanging = PasswordChange.guards.Changing(model.passwordChange);
  const isEnabled = canChangePassword(model);

  return h.section
    .attr("aria-labelledby", "change-password-heading")
    .class("mb-10")
    .children(
      h.h2
        .attr("id", "change-password-heading")
        .class("text-xl font-semibold text-gray-800 mb-3")
        .children("Change password"),
      h.p.class("text-gray-600 mb-6").children("Changing your password signs out every other device."),
      PasswordChangeNotice(h, model.passwordChange),
      h.form
        .class("space-y-6")
        .attr("aria-label", "Change password")
        .on("submit", AccountPageMessage.SubmittedPasswordChange())
        .children(
          UsernameField(h, email),
          SecretField(h, {
            id: "current-password",
            label: "Current password",
            value: Redacted.value(model.currentPassword),
            autocomplete: "current-password",
            isDisabled: isChanging,
            onInput: (value) => AccountPageMessage.ChangedCurrentPassword({ value: redactPassword(value) }),
          }),
          SecretField(h, {
            id: "new-password",
            label: `New password, at least ${MINIMUM_PASSWORD_LENGTH} characters`,
            value: Redacted.value(model.newPassword),
            autocomplete: "new-password",
            isDisabled: isChanging,
            onInput: (value) => AccountPageMessage.ChangedNewPassword({ value: redactPassword(value) }),
          }),
          Button(h, { isDisabled: !isEnabled, type: "submit" })
            .class(buttonClass(isEnabled, "bg-blue-600 text-white hover:bg-blue-700"))
            .children(isChanging ? "Changing..." : "Change password"),
        ),
    );
};

const AccountSection = (h: H, model: AccountPageModel) =>
  Deletion.guards.Reauthenticating(model.deletion) && Identity.guards.Loaded(model.identity)
    ? ConfirmSection(h, model, model.deletion.reauthentication, model.deletion.link, model.identity.email)
    : h.div.children(
        Identity.guards.Loaded(model.identity) ? ChangePasswordSection(h, model, model.identity.email) : null,
        DeleteSection(h, model),
      );

export const view = (h: H, model: AccountPageModel) =>
  h.div
    .class("max-w-md mx-auto px-4")
    .children(
      h.div
        .class("bg-white rounded-xl shadow-lg p-8")
        .children(
          h.h1.class("text-3xl font-bold text-gray-800 mb-2").children("Your account"),
          IdentityView(h, model.identity),
          AccountSection(h, model),
        ),
    );
