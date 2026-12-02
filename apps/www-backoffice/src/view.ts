import { clsx } from "clsx";
import * as Array from "effect/Array";
import type * as Types from "effect/Types";
import { FieldValidation } from "foldkit";
import type { Field } from "foldkit/fieldValidation";
import type { Html } from "foldkit/html";

import { Button, Input } from "@foldkit/ui";

import { normalizeEmail } from "@pourover/auth/BackofficeRpcs";

import { ApplicationComposition, type ApplicationViewBuilder } from "./composition.ts";
import { Message } from "./message.ts";
import { Creation, type EmployeeForm, type Login, LoginRequest, Session } from "./model.ts";

type SignedIn = Types.ExtractTag<Session, "SignedIn">;

type FieldViewConfig = Readonly<{
  id: string;
  labelText: string;
  field: Field<string>;
  onUpdate: (value: string) => Message;
  type: "text" | "email";
  autocomplete: string;
  isDisabled: boolean;
}>;

const fieldView = (
  { id, labelText, field, onUpdate, type, autocomplete, isDisabled }: FieldViewConfig,
  h: ApplicationViewBuilder,
): Html =>
  Input.view(
    {
      id,
      type,
      value: field.value,
      onInput: onUpdate,
      isDisabled,
      isInvalid: FieldValidation.isInvalid(field),
      hasDescription: FieldValidation.isInvalid(field),
      toView: (attributes) =>
        h.div(
          [],
          [
            h.label([...attributes.label, h.Class("block text-sm font-medium text-gray-700 mb-1")], [labelText]),
            h.input([
              ...attributes.input,
              h.Autocomplete(autocomplete),
              h.Class(
                clsx(
                  "w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500",
                  "disabled:bg-gray-100 disabled:text-gray-500",
                  FieldValidation.isInvalid(field) ? "border-red-500" : "border-gray-300",
                ),
              ),
            ]),
            FieldValidation.match(field, {
              onNotValidated: () => h.empty,
              onValidating: () => h.empty,
              onValid: () => h.empty,
              onInvalid: ({ errors }) =>
                h.p([...attributes.description, h.Class("text-red-700 text-sm mt-1")], [Array.headNonEmpty(errors)]),
            }),
          ],
        ),
    },
    h,
  );

const primaryButtonClass = (isBusy: boolean) =>
  clsx(
    "w-full sm:w-auto px-6 py-3 font-medium rounded-lg transition focus:outline-none focus:ring-2 focus:ring-offset-2",
    "focus:ring-blue-500",
    isBusy ? "bg-blue-300 text-white cursor-wait" : "bg-blue-600 text-white hover:bg-blue-700 cursor-pointer",
  );

const secondaryButtonClass =
  "px-4 py-2 text-sm font-medium rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 " +
  "focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer";

const submitButton = (label: string, isBusy: boolean, h: ApplicationViewBuilder): Html =>
  Button.view(
    {
      type: "submit",
      isDisabled: isBusy,
      toView: (attributes) =>
        h.button([...attributes.button, h.AriaBusy(isBusy), h.Class(primaryButtonClass(isBusy))], [label]),
    },
    h,
  );

const actionButton = (label: string, onClick: Message, h: ApplicationViewBuilder): Html =>
  Button.view(
    {
      onClick,
      toView: (attributes) => h.button([...attributes.button, h.Class(secondaryButtonClass)], [label]),
    },
    h,
  );

const notice = (tone: "info" | "success" | "error", content: ReadonlyArray<Html | string>, h: ApplicationViewBuilder) =>
  h.div(
    [
      h.Role(tone === "error" ? "alert" : "status"),
      h.Class(
        clsx(
          "p-4 border rounded-lg text-sm space-y-2",
          tone === "error" && "bg-red-50 border-red-200 text-red-800",
          tone === "info" && "bg-blue-50 border-blue-200 text-blue-800",
          tone === "success" && "bg-green-50 border-green-200 text-green-900",
        ),
      ),
    ],
    [...content],
  );

const card = (content: ReadonlyArray<Html>, h: ApplicationViewBuilder) =>
  h.section([h.Class("bg-white rounded-xl shadow-sm border border-gray-200 p-6 sm:p-8 space-y-6")], [...content]);

const heading = (text: string, h: ApplicationViewBuilder) =>
  h.h1([h.Class("text-2xl font-bold text-gray-900")], [text]);

const userId = (id: string, h: ApplicationViewBuilder) =>
  h.code([h.Class("font-mono text-sm break-all bg-white/70 rounded px-1")], [id]);

const loginNotice = (login: Login, h: ApplicationViewBuilder): Html =>
  LoginRequest.match(login.request, {
    Idle: () => h.empty,
    Sending: () => h.empty,
    Sent: ({ email }) =>
      notice(
        "info",
        [
          h.p([], [`We asked for a sign-in link for ${email}.`]),
          h.p([], ["Open it in this browser to continue. If nothing arrives, check the address and try again."]),
        ],
        h,
      ),
    Refused: () => notice("error", ["This browser is not allowed to sign in to the backoffice."], h),
    Unavailable: () => notice("error", ["Sign-in is unavailable right now. Try again in a moment."], h),
  });

const signedOutView = (login: Login, ended: boolean, h: ApplicationViewBuilder): Html => {
  const isSending = LoginRequest.guards.Sending(login.request);

  return card(
    [
      heading("Sign in", h),
      ended ? notice("info", ["Your session ended. Sign in again to continue."], h) : h.empty,
      loginNotice(login, h),
      h.form(
        [h.Class("space-y-6"), h.OnSubmit(Message.SubmittedLogin()), h.Novalidate(true)],
        [
          fieldView(
            {
              id: "login-email",
              labelText: "Email",
              field: login.email,
              onUpdate: (value) => Message.ChangedLoginEmail({ value }),
              type: "email",
              autocomplete: "email",
              isDisabled: isSending,
            },
            h,
          ),
          submitButton(isSending ? "Sending link…" : "Email me a sign-in link", isSending, h),
        ],
      ),
    ],
    h,
  );
};

const creationResult = (form: EmployeeForm, h: ApplicationViewBuilder): Html =>
  Creation.match(form.creation, {
    Idle: () => h.empty,
    Creating: () => h.empty,
    Created: ({ account }) =>
      notice(
        "success",
        [
          h.p([h.Class("font-semibold")], ["Account created"]),
          h.dl(
            [h.Class("grid grid-cols-1 sm:grid-cols-[8rem_1fr] gap-x-4 gap-y-1")],
            [
              h.dt([h.Class("font-medium")], ["Name"]),
              h.dd([h.Class("break-words")], [account.name]),
              h.dt([h.Class("font-medium")], ["Email"]),
              h.dd([h.Class("break-all")], [account.email]),
              h.dt([h.Class("font-medium")], ["User ID"]),
              h.dd([], [userId(account.userId, h)]),
            ],
          ),
          h.p([], ["No email was sent to this address. The account has no backoffice access."]),
        ],
        h,
      ),
    Duplicate: ({ email, userId: existing }) =>
      notice(
        "info",
        [
          h.p([h.Class("font-semibold")], [`An account already uses ${normalizeEmail(email)}`]),
          h.p([], ["Existing user ID: ", userId(existing, h)]),
          h.p([], ["Nothing was changed."]),
        ],
        h,
      ),
    Rejected: () => notice("error", ["The account could not be created. Check the name and email."], h),
    Uncertain: ({ email }) =>
      notice(
        "error",
        [
          h.p(
            [h.Class("font-semibold")],
            [`We could not confirm whether the account for ${normalizeEmail(email)} was created.`],
          ),
          h.p(
            [],
            [
              "Create it again with the same email. If the first attempt went through, you will see the existing account instead.",
            ],
          ),
        ],
        h,
      ),
  });

const signedInView = ({ identity, form }: SignedIn, h: ApplicationViewBuilder): Html => {
  const isCreating = Creation.guards.Creating(form.creation);

  return h.div(
    [h.Class("space-y-6")],
    [
      card(
        [
          heading("Create an employee account", h),
          h.p(
            [h.Class("text-gray-600")],
            ["The new account can sign in with its email. It does not get backoffice access."],
          ),
          h.form(
            [h.Class("space-y-5"), h.OnSubmit(Message.SubmittedEmployee()), h.Novalidate(true)],
            [
              fieldView(
                {
                  id: "employee-name",
                  labelText: "Name",
                  field: form.name,
                  onUpdate: (value) => Message.ChangedEmployeeName({ value }),
                  type: "text",
                  autocomplete: "off",
                  isDisabled: isCreating,
                },
                h,
              ),
              fieldView(
                {
                  id: "employee-email",
                  labelText: "Email",
                  field: form.email,
                  onUpdate: (value) => Message.ChangedEmployeeEmail({ value }),
                  type: "email",
                  autocomplete: "off",
                  isDisabled: isCreating,
                },
                h,
              ),
              submitButton(isCreating ? "Creating account…" : "Create account", isCreating, h),
            ],
          ),
          h.div([h.AriaLive("polite")], [creationResult(form, h)]),
        ],
        h,
      ),
      h.section(
        [h.Class("text-sm text-gray-600 px-1")],
        [h.p([], ["Signed in as ", h.span([h.Class("font-medium text-gray-900 break-all")], [identity.email])])],
      ),
    ],
  );
};

const messageView = (
  title: string,
  body: string,
  actions: ReadonlyArray<Html>,
  tone: "info" | "error",
  h: ApplicationViewBuilder,
): Html =>
  card(
    [
      heading(title, h),
      notice(tone, [body], h),
      Array.isReadonlyArrayNonEmpty(actions) ? h.div([h.Class("flex flex-wrap gap-3")], [...actions]) : h.empty,
    ],
    h,
  );

const statusView = (text: string, h: ApplicationViewBuilder): Html =>
  h.p([h.Role("status"), h.Class("text-gray-600")], [text]);

const header = (session: Session, h: ApplicationViewBuilder): Html =>
  h.header(
    [h.Class("bg-white border-b border-gray-200")],
    [
      h.div(
        [h.Class("max-w-3xl mx-auto px-4 py-4 flex flex-wrap items-center justify-between gap-3")],
        [
          h.p([h.Class("font-semibold text-gray-900")], ["Pourover backoffice"]),
          Session.guards.SignedIn(session) ? actionButton("Sign out", Message.ClickedSignOut(), h) : h.empty,
        ],
      ),
    ],
  );

const content = (session: Session, h: ApplicationViewBuilder): Html =>
  Session.match(session, {
    Loading: () => statusView("Checking your session…", h),
    SignedOut: ({ login, ended }) => signedOutView(login, ended, h),
    Denied: () =>
      messageView(
        "No backoffice access",
        "This account cannot use the backoffice. Sign out and sign in with the owner's account.",
        [actionButton("Sign out", Message.ClickedSignOut(), h), actionButton("Try again", Message.ClickedRetry(), h)],
        "error",
        h,
      ),
    Unavailable: () =>
      messageView(
        "Backoffice unavailable",
        "We could not check your session. Try again in a moment.",
        [actionButton("Try again", Message.ClickedRetry(), h)],
        "error",
        h,
      ),
    SigningOut: () => statusView("Signing out…", h),
    SignOutUnconfirmed: () =>
      messageView(
        "Sign-out not confirmed",
        "We could not confirm that you signed out. Try again before you leave this browser.",
        [actionButton("Sign out again", Message.ClickedSignOut(), h)],
        "error",
        h,
      ),
    SignedIn: (signedIn) => signedInView(signedIn, h),
  });

export const title = (session: Session): string =>
  Session.match(session, {
    Loading: () => "Backoffice",
    SignedOut: () => "Sign in · Backoffice",
    Denied: () => "No access · Backoffice",
    Unavailable: () => "Unavailable · Backoffice",
    SigningOut: () => "Signing out · Backoffice",
    SignOutUnconfirmed: () => "Sign-out not confirmed · Backoffice",
    SignedIn: () => "Employee accounts · Backoffice",
  });

export const view = ApplicationComposition.makeView((model, h) => ({
  title: title(model.session),
  body: h.div(
    [h.Class("min-h-screen bg-gray-50")],
    [header(model.session, h), h.main([h.Class("max-w-3xl mx-auto px-4 py-8")], [content(model.session, h)])],
  ),
}));
