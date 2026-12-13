import { clsx } from "clsx";
import * as Array from "effect/Array";
import type * as Types from "effect/Types";

import type * as Html from "@effect/ui/html/Html";
import type * as View from "@effect/ui/View";

import { normalizeEmail } from "@pourover/auth/BackofficeRpcs";
import { Button } from "@pourover/ui-www/Button";
import { type Field, isInvalid, match } from "@pourover/ui-www/Field";
import { Input } from "@pourover/ui-www/Input";

import { Message } from "./message.ts";
import { Creation, type EmployeeForm, type Login, LoginRequest, type Model, Session } from "./model.ts";

type H = Html.H<Message>;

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

const FieldView = (h: H, { id, labelText, field, onUpdate, type, autocomplete, isDisabled }: FieldViewConfig) => {
  const input = Input(h, {
    id,
    type,
    value: field.value,
    onInput: onUpdate,
    isDisabled,
    isInvalid: isInvalid(field),
    hasDescription: isInvalid(field),
  });

  return h.div.children(
    input.label(h.label).class("block text-sm font-medium text-gray-700 mb-1").children(labelText),
    input.input
      .attr("autocomplete", autocomplete)
      .class(
        clsx(
          "w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500",
          "disabled:bg-gray-100 disabled:text-gray-500",
          isInvalid(field) ? "border-red-500" : "border-gray-300",
        ),
      ),
    match(field, {
      onNotValidated: () => null,
      onValidating: () => null,
      onValid: () => null,
      onInvalid: ({ errors }) =>
        input.description(h.p).class("text-red-700 text-sm mt-1").children(Array.headNonEmpty(errors)),
    }),
  );
};

const primaryButtonClass = (isBusy: boolean) =>
  clsx(
    "w-full sm:w-auto px-6 py-3 font-medium rounded-lg transition focus:outline-none focus:ring-2 focus:ring-offset-2",
    "focus:ring-blue-500",
    isBusy ? "bg-blue-300 text-white cursor-wait" : "bg-blue-600 text-white hover:bg-blue-700 cursor-pointer",
  );

const secondaryButtonClass =
  "px-4 py-2 text-sm font-medium rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 " +
  "focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer";

const SubmitButton = (h: H, label: string, isBusy: boolean) =>
  Button(h, { type: "submit", isDisabled: isBusy })
    .attr("aria-busy", isBusy ? "true" : "false")
    .class(primaryButtonClass(isBusy))
    .children(label);

const ActionButton = (h: H, label: string, onClick: Message) =>
  Button(h, { onClick }).class(secondaryButtonClass).children(label);

const Notice = (h: H, tone: "info" | "success" | "error", content: View.Children<Message, never>) =>
  h.div
    .attr("role", tone === "error" ? "alert" : "status")
    .class(
      clsx(
        "p-4 border rounded-lg text-sm space-y-2",
        tone === "error" && "bg-red-50 border-red-200 text-red-800",
        tone === "info" && "bg-blue-50 border-blue-200 text-blue-800",
        tone === "success" && "bg-green-50 border-green-200 text-green-900",
      ),
    )
    .children(content);

const Card = (h: H, content: View.Children<Message, never>) =>
  h.section.class("bg-white rounded-xl shadow-sm border border-gray-200 p-6 sm:p-8 space-y-6").children(content);

const Heading = (h: H, text: string) => h.h1.class("text-2xl font-bold text-gray-900").children(text);

const UserId = (h: H, id: string) => h.code.class("font-mono text-sm break-all bg-white/70 rounded px-1").children(id);

const LoginNotice = (h: H, login: Login) =>
  LoginRequest.match(login.request, {
    Idle: () => null,
    Sending: () => null,
    Sent: ({ email }) =>
      Notice(h, "info", [
        h.p.children(`We asked for a sign-in link for ${email}.`),
        h.p.children("Open it in this browser to continue. If nothing arrives, check the address and try again."),
      ]),
    Refused: () => Notice(h, "error", ["This browser is not allowed to sign in to the backoffice."]),
    Unavailable: () => Notice(h, "error", ["Sign-in is unavailable right now. Try again in a moment."]),
  });

const SignedOutView = (h: H, login: Login, ended: boolean) => {
  const isSending = LoginRequest.guards.Sending(login.request);

  return Card(h, [
    Heading(h, "Sign in"),
    ended ? Notice(h, "info", ["Your session ended. Sign in again to continue."]) : null,
    LoginNotice(h, login),
    h.form
      .class("space-y-6")
      .on("submit", Message.SubmittedLogin())
      .attr("novalidate", "")
      .children(
        FieldView(h, {
          id: "login-email",
          labelText: "Email",
          field: login.email,
          onUpdate: (value) => Message.ChangedLoginEmail({ value }),
          type: "email",
          autocomplete: "email",
          isDisabled: isSending,
        }),
        SubmitButton(h, isSending ? "Sending link…" : "Email me a sign-in link", isSending),
      ),
  ]);
};

const CreationResult = (h: H, form: EmployeeForm) =>
  Creation.match(form.creation, {
    Idle: () => null,
    Creating: () => null,
    Created: ({ account }) =>
      Notice(h, "success", [
        h.p.class("font-semibold").children("Account created"),
        h.dl
          .class("grid grid-cols-1 sm:grid-cols-[8rem_1fr] gap-x-4 gap-y-1")
          .children(
            h.dt.class("font-medium").children("Name"),
            h.dd.class("break-words").children(account.name),
            h.dt.class("font-medium").children("Email"),
            h.dd.class("break-all").children(account.email),
            h.dt.class("font-medium").children("User ID"),
            h.dd.children(UserId(h, account.userId)),
          ),
        h.p.children("No email was sent to this address. The account has no backoffice access."),
      ]),
    Duplicate: ({ email, userId: existing }) =>
      Notice(h, "info", [
        h.p.class("font-semibold").children(`An account already uses ${normalizeEmail(email)}`),
        h.p.children("Existing user ID: ", UserId(h, existing)),
        h.p.children("Nothing was changed."),
      ]),
    Rejected: () => Notice(h, "error", ["The account could not be created. Check the name and email."]),
    Uncertain: ({ email }) =>
      Notice(h, "error", [
        h.p
          .class("font-semibold")
          .children(`We could not confirm whether the account for ${normalizeEmail(email)} was created.`),
        h.p.children(
          "Create it again with the same email. If the first attempt went through, you will see the existing account instead.",
        ),
      ]),
  });

const SignedInView = (h: H, { identity, form }: SignedIn) => {
  const isCreating = Creation.guards.Creating(form.creation);

  return h.div.class("space-y-6").children(
    Card(h, [
      Heading(h, "Create an employee account"),
      h.p
        .class("text-gray-600")
        .children("The new account can sign in with its email. It does not get backoffice access."),
      h.form
        .class("space-y-5")
        .on("submit", Message.SubmittedEmployee())
        .attr("novalidate", "")
        .children(
          FieldView(h, {
            id: "employee-name",
            labelText: "Name",
            field: form.name,
            onUpdate: (value) => Message.ChangedEmployeeName({ value }),
            type: "text",
            autocomplete: "off",
            isDisabled: isCreating,
          }),
          FieldView(h, {
            id: "employee-email",
            labelText: "Email",
            field: form.email,
            onUpdate: (value) => Message.ChangedEmployeeEmail({ value }),
            type: "email",
            autocomplete: "off",
            isDisabled: isCreating,
          }),
          SubmitButton(h, isCreating ? "Creating account…" : "Create account", isCreating),
        ),
      h.div.attr("aria-live", "polite").children(CreationResult(h, form)),
    ]),
    h.section
      .class("text-sm text-gray-600 px-1")
      .children(
        h.p.children("Signed in as ", h.span.class("font-medium text-gray-900 break-all").children(identity.email)),
      ),
  );
};

const MessageView = (
  h: H,
  title: string,
  body: string,
  actions: View.Children<Message, never>,
  tone: "info" | "error",
) =>
  Card(h, [
    Heading(h, title),
    Notice(h, tone, [body]),
    Array.isReadonlyArrayNonEmpty(actions) ? h.div.class("flex flex-wrap gap-3").children(actions) : null,
  ]);

const StatusView = (h: H, text: string) => h.p.attr("role", "status").class("text-gray-600").children(text);

const Header = (h: H, session: Session) =>
  h.header
    .class("bg-white border-b border-gray-200")
    .children(
      h.div
        .class("max-w-3xl mx-auto px-4 py-4 flex flex-wrap items-center justify-between gap-3")
        .children(
          h.p.class("font-semibold text-gray-900").children("Pourover backoffice"),
          Session.guards.SignedIn(session) ? ActionButton(h, "Sign out", Message.ClickedSignOut()) : null,
        ),
    );

const Content = (h: H, session: Session) =>
  Session.match(session, {
    Loading: () => StatusView(h, "Checking your session…"),
    SignedOut: ({ login, ended }) => SignedOutView(h, login, ended),
    Denied: () =>
      MessageView(
        h,
        "No backoffice access",
        "This account cannot use the backoffice. Sign out and sign in with the owner's account.",
        [ActionButton(h, "Sign out", Message.ClickedSignOut()), ActionButton(h, "Try again", Message.ClickedRetry())],
        "error",
      ),
    Unavailable: () =>
      MessageView(
        h,
        "Backoffice unavailable",
        "We could not check your session. Try again in a moment.",
        [ActionButton(h, "Try again", Message.ClickedRetry())],
        "error",
      ),
    SigningOut: () => StatusView(h, "Signing out…"),
    SignOutUnconfirmed: () =>
      MessageView(
        h,
        "Sign-out not confirmed",
        "We could not confirm that you signed out. Try again before you leave this browser.",
        [ActionButton(h, "Sign out again", Message.ClickedSignOut())],
        "error",
      ),
    SignedIn: (signedIn) => SignedInView(h, signedIn),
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

export const view = (h: H, { session }: Model) =>
  h.div
    .class("min-h-screen bg-gray-50")
    .children(Header(h, session), h.main.class("max-w-3xl mx-auto px-4 py-8").children(Content(h, session)));
