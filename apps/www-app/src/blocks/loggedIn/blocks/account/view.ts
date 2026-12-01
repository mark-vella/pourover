import { clsx } from "clsx";
import * as Redacted from "effect/Redacted";
import type { Html } from "foldkit/html";

import { Button, Input } from "@foldkit/ui";

import { MINIMUM_PASSWORD_LENGTH, redactPassword } from "../../../../domain/Password.ts";
import { PASSWORD_FIELD_ID } from "./command.ts";
import { AccountComposition, type AccountViewBuilder } from "./composition.ts";
import { Message } from "./message.ts";
import {
  Deletion,
  Identity,
  type Model,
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

const alert = (children: ReadonlyArray<Html | string>, h: AccountViewBuilder): Html =>
  h.div(
    [
      h.Role("alert"),
      h.Class(
        "mb-6 p-3 border rounded-lg text-sm bg-red-50 border-red-200 text-red-700 flex justify-between items-center gap-4",
      ),
    ],
    children,
  );

const status = (text: string, h: AccountViewBuilder): Html =>
  h.div(
    [h.Role("status"), h.Class("mb-6 p-3 border rounded-lg text-sm bg-blue-50 border-blue-200 text-blue-700")],
    [text],
  );

const retryButton = (message: typeof Message.Type, h: AccountViewBuilder): Html =>
  h.button([h.Type("button"), h.OnClick(message), h.Class("font-medium underline cursor-pointer")], ["Try again"]);

const identityView = (identity: Identity, h: AccountViewBuilder): Html =>
  Identity.guards.Unavailable(identity)
    ? alert([h.p([], [identityText(identity)]), retryButton(Message.ClickedRetryLoadSignedInEmail(), h)], h)
    : h.p([h.Class("text-gray-600 mb-8 break-words")], [identityText(identity)]);

const deletionNotice = (deletion: Deletion, h: AccountViewBuilder): Html =>
  Deletion.match(deletion, {
    Idle: () => h.empty,
    LinkExpired: () =>
      alert(
        [
          h.p(
            [],
            [
              "That sign-in link has expired or was already used. To delete your account, type your email address again.",
            ],
          ),
        ],
        h,
      ),
    Deleting: () => h.empty,
    DeletingAfterSignIn: () => h.empty,
    Resending: () => h.empty,
    Refused: () => alert([h.p([], ["This account cannot be deleted here."])], h),
    Unconfirmed: () =>
      alert([h.p([], ["We could not confirm that your account was deleted. Try again in a moment."])], h),
    Reauthenticating: () => h.empty,
    SigningOut: () => h.empty,
    SignOutFailed: () =>
      alert(
        [
          h.p([], ["Your account is being deleted, but we could not sign you out on this device."]),
          retryButton(Message.ClickedRetrySignOut(), h),
        ],
        h,
      ),
  });

const confirmationField = (model: Model, email: string, h: AccountViewBuilder): Html =>
  Input.view(
    {
      id: "delete-confirmation",
      value: model.confirmation,
      onInput: (value) => Message.ChangedConfirmation({ value }),
      toView: (attributes) =>
        h.div(
          [],
          [
            h.label(
              [...attributes.label, h.Class("block text-sm font-medium text-gray-700 mb-1 break-words")],
              [`To confirm, type your email address, ${email}`],
            ),
            h.input([
              ...attributes.input,
              h.Autocomplete("off"),
              h.Spellcheck(false),
              h.Class(inputClass("focus:ring-red-500")),
            ]),
          ],
        ),
    },
    h,
  );

const deleteButton = (model: Model, h: AccountViewBuilder): Html => {
  const isEnabled = canDelete(model);

  return Button.view(
    {
      isDisabled: !isEnabled,
      type: "submit",
      toView: (attributes) =>
        h.button(
          [...attributes.button, h.Class(buttonClass(isEnabled, "bg-red-600 text-white hover:bg-red-700"))],
          [deleteLabel(model.deletion)],
        ),
    },
    h,
  );
};

const deletionForm = (model: Model, h: AccountViewBuilder): Html =>
  Identity.guards.Loaded(model.identity)
    ? h.form(
        [h.Class("space-y-6"), h.AriaLabel("Delete my account"), h.OnSubmit(Message.SubmittedDeletion())],
        [confirmationField(model, model.identity.email, h), deleteButton(model, h)],
      )
    : h.empty;

const deleteSection = (model: Model, h: AccountViewBuilder): Html =>
  h.section(
    [h.AriaLabelledBy("delete-account-heading")],
    [
      h.h2(
        [h.Id("delete-account-heading"), h.Class("text-xl font-semibold text-gray-800 mb-3")],
        ["Delete my account"],
      ),
      h.p(
        [h.Class("text-gray-600 mb-6")],
        [
          "Deleting your account is permanent. It removes your onboarding profile and your sign-in account, and it cannot be undone.",
        ],
      ),
      deletionNotice(model.deletion, h),
      deletionForm(model, h),
    ],
  );

const linkSent = (email: string, h: AccountViewBuilder): Html =>
  status(`We sent a sign-in link to ${email}. Open it within 5 minutes, on this device. It brings you back here.`, h);

const reauthenticationNotice = (reauthentication: Reauthentication, email: string, h: AccountViewBuilder): Html =>
  Reauthentication.match(reauthentication, {
    Asked: () => h.empty,
    TookTooLong: () => alert([h.p([], ["That took longer than 10 minutes. Sign in again to confirm."])], h),
    CheckingPassword: () => h.empty,
    RefusedPassword: ({ problem }) =>
      alert(
        [
          h.p(
            [],
            [
              PasswordProblem.match(problem, {
                Wrong: () => "That password is not right. If you have no password, use the email link.",
                Unverified: () => "Verify your email first. We sent you a new link.",
                Unchecked: () => "We could not check your password. Try again in a moment.",
              }),
            ],
          ),
        ],
        h,
      ),
    SendingLink: () => h.empty,
    SentLink: () => linkSent(email, h),
    LinkNotSent: () => alert([h.p([], ["We could not send the link. Try again in a moment."])], h),
  });

const passwordField = (model: Model, isDisabled: boolean, h: AccountViewBuilder): Html =>
  Input.view(
    {
      id: PASSWORD_FIELD_ID,
      type: "password",
      value: Redacted.value(model.password),
      isDisabled,
      onInput: (value) => Message.ChangedPassword({ value: redactPassword(value) }),
      toView: (attributes) =>
        h.div(
          [],
          [
            h.label([...attributes.label, h.Class("block text-sm font-medium text-gray-700 mb-1")], ["Password"]),
            h.input([
              ...attributes.input,
              h.Autocomplete("current-password"),
              h.Class(inputClass("focus:ring-blue-500")),
            ]),
          ],
        ),
    },
    h,
  );

const confirmButton = (model: Model, isChecking: boolean, h: AccountViewBuilder): Html => {
  const isEnabled = canSignInAgain(model);

  return Button.view(
    {
      isDisabled: !isEnabled,
      type: "submit",
      toView: (attributes) =>
        h.button(
          [...attributes.button, h.Class(buttonClass(isEnabled, "bg-blue-600 text-white hover:bg-blue-700"))],
          [isChecking ? "Checking..." : "Confirm with password"],
        ),
    },
    h,
  );
};

const usernameField = (email: string, h: AccountViewBuilder): Html =>
  h.input([h.Type("text"), h.Name("username"), h.Autocomplete("username"), h.Value(email), h.Hidden(true)]);

const sendLinkLabel = (reauthentication: Reauthentication, link: SignInLink): string =>
  Reauthentication.guards.SendingLink(reauthentication)
    ? "Sending..."
    : SignInLink.match(link, {
        NotSent: () => "Email me a sign-in link",
        CoolingDown: () => "Send again",
        Resendable: () => "Send again",
      });

const cancelButton = (h: AccountViewBuilder): Html =>
  Button.view(
    {
      onClick: Message.ClickedCancelReauthentication(),
      toView: (attributes) =>
        h.button(
          [
            ...attributes.button,
            h.Class("w-full mt-4 py-2 font-medium text-gray-600 hover:text-gray-800 cursor-pointer"),
          ],
          ["Cancel"],
        ),
    },
    h,
  );

const sendLinkButton = (
  model: Model,
  reauthentication: Reauthentication,
  link: SignInLink,
  h: AccountViewBuilder,
): Html => {
  const isEnabled = canSendSignInLink(model);

  return Button.view(
    {
      isDisabled: !isEnabled,
      onClick: Message.ClickedSendSignInLink(),
      toView: (attributes) =>
        h.button(
          [
            ...attributes.button,
            h.Class(buttonClass(isEnabled, "bg-white text-blue-700 border border-blue-600 hover:bg-blue-50")),
          ],
          [sendLinkLabel(reauthentication, link)],
        ),
    },
    h,
  );
};

const confirmSection = (
  model: Model,
  reauthentication: Reauthentication,
  link: SignInLink,
  email: string,
  h: AccountViewBuilder,
) =>
  h.section(
    [h.AriaLabelledBy("confirm-identity-heading")],
    [
      h.h2(
        [h.Id("confirm-identity-heading"), h.Class("text-xl font-semibold text-gray-800 mb-3")],
        ["Confirm it's you"],
      ),
      h.p(
        [h.Class("text-gray-600 mb-6")],
        [
          "To delete your account, sign in again first. This stops someone who has your device or session from deleting it.",
        ],
      ),
      reauthenticationNotice(reauthentication, email, h),
      h.form(
        [h.Class("space-y-6"), h.AriaLabel("Confirm it's you"), h.OnSubmit(Message.SubmittedPassword())],
        [
          usernameField(email, h),
          passwordField(model, Reauthentication.guards.CheckingPassword(reauthentication), h),
          confirmButton(model, Reauthentication.guards.CheckingPassword(reauthentication), h),
        ],
      ),
      h.p([h.Class("my-4 text-center text-sm text-gray-500")], ["or"]),
      sendLinkButton(model, reauthentication, link, h),
      cancelButton(h),
    ],
  );

const passwordChangeNotice = (passwordChange: PasswordChange, h: AccountViewBuilder): Html =>
  PasswordChange.match(passwordChange, {
    Idle: () => h.empty,
    Changing: () => h.empty,
    Changed: () => status("Your password is changed. Every other device was signed out.", h),
    Failed: ({ problem }) =>
      alert(
        [
          h.p(
            [],
            [
              PasswordChangeProblem.match(problem, {
                Wrong: () => "That current password is not right.",
                NoPassword: () => "Your account has no password. You sign in with an email link.",
                Rejected: () => `Choose a new password of ${MINIMUM_PASSWORD_LENGTH} to 128 characters.`,
                TooManyRequests: () => "Too many attempts from this network. Wait a minute, then try again.",
                SignedOut: () => "Your session has ended. Sign in again.",
                Unavailable: () => "We could not change your password. Try again in a moment.",
              }),
            ],
          ),
        ],
        h,
      ),
  });

type SecretFieldConfig = Readonly<{
  id: string;
  label: string;
  value: string;
  autocomplete: "current-password" | "new-password";
  isDisabled: boolean;
  onInput: (value: string) => typeof Message.Type;
}>;

const secretField = (
  { id, label, value, autocomplete, isDisabled, onInput }: SecretFieldConfig,
  h: AccountViewBuilder,
) =>
  Input.view(
    {
      id,
      type: "password",
      value,
      isDisabled,
      onInput,
      toView: (attributes) =>
        h.div(
          [],
          [
            h.label([...attributes.label, h.Class("block text-sm font-medium text-gray-700 mb-1")], [label]),
            h.input([...attributes.input, h.Autocomplete(autocomplete), h.Class(inputClass("focus:ring-blue-500"))]),
          ],
        ),
    },
    h,
  );

const changePasswordSection = (model: Model, email: string, h: AccountViewBuilder): Html => {
  const isChanging = PasswordChange.guards.Changing(model.passwordChange);
  const isEnabled = canChangePassword(model);

  return h.section(
    [h.AriaLabelledBy("change-password-heading"), h.Class("mb-10")],
    [
      h.h2([h.Id("change-password-heading"), h.Class("text-xl font-semibold text-gray-800 mb-3")], ["Change password"]),
      h.p([h.Class("text-gray-600 mb-6")], ["Changing your password signs out every other device."]),
      passwordChangeNotice(model.passwordChange, h),
      h.form(
        [h.Class("space-y-6"), h.AriaLabel("Change password"), h.OnSubmit(Message.SubmittedPasswordChange())],
        [
          usernameField(email, h),
          secretField(
            {
              id: "current-password",
              label: "Current password",
              value: Redacted.value(model.currentPassword),
              autocomplete: "current-password",
              isDisabled: isChanging,
              onInput: (value) => Message.ChangedCurrentPassword({ value: redactPassword(value) }),
            },
            h,
          ),
          secretField(
            {
              id: "new-password",
              label: `New password, at least ${MINIMUM_PASSWORD_LENGTH} characters`,
              value: Redacted.value(model.newPassword),
              autocomplete: "new-password",
              isDisabled: isChanging,
              onInput: (value) => Message.ChangedNewPassword({ value: redactPassword(value) }),
            },
            h,
          ),
          Button.view(
            {
              isDisabled: !isEnabled,
              type: "submit",
              toView: (attributes) =>
                h.button(
                  [...attributes.button, h.Class(buttonClass(isEnabled, "bg-blue-600 text-white hover:bg-blue-700"))],
                  [isChanging ? "Changing..." : "Change password"],
                ),
            },
            h,
          ),
        ],
      ),
    ],
  );
};

const accountSection = (model: Model, h: AccountViewBuilder): Html =>
  Deletion.guards.Reauthenticating(model.deletion) && Identity.guards.Loaded(model.identity)
    ? confirmSection(model, model.deletion.reauthentication, model.deletion.link, model.identity.email, h)
    : h.div(
        [],
        [
          Identity.guards.Loaded(model.identity) ? changePasswordSection(model, model.identity.email, h) : h.empty,
          deleteSection(model, h),
        ],
      );

export const view = AccountComposition.makeView((model, h) =>
  h.div(
    [h.Class("max-w-md mx-auto px-4")],
    [
      h.div(
        [h.Class("bg-white rounded-xl shadow-lg p-8")],
        [
          h.h1([h.Class("text-3xl font-bold text-gray-800 mb-2")], ["Your account"]),
          identityView(model.identity, h),
          accountSection(model, h),
        ],
      ),
    ],
  ),
);
