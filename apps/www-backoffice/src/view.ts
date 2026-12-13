import { clsx } from "clsx";
import * as Array from "effect/Array";
import type * as Types from "effect/Types";
import type * as Html from "effect/ui/html/Html";
import type * as View from "effect/ui/View";

import { normalizeEmail } from "@pourover/auth/BackofficeRpcs";
import { Button } from "@pourover/ui-www/Button";
import * as Field from "@pourover/ui-www/Field";
import { Input } from "@pourover/ui-www/Input";

import { Message } from "./message.ts";
import * as Model from "./model.ts";

type H = Html.H<Message>;

type SignedIn = Types.ExtractTag<Model.Session, "SignedIn">;

type SignedOut = Types.ExtractTag<Model.Session, "SignedOut">;

type FieldViewConfig = Readonly<{
  id: string;
  labelText: string;
  field: Field.Field<string>;
  onUpdate: (value: string) => Message;
  type: "text" | "email";
  autocomplete: string;
  isDisabled: boolean;
}>;

const FieldView = (h: H, config: FieldViewConfig) => {
  const input = Input(h, {
    id: config.id,
    type: config.type,
    value: config.field.value,
    onInput: config.onUpdate,
    isDisabled: config.isDisabled,
    isInvalid: Field.isInvalid(config.field),
    hasDescription: Field.isInvalid(config.field),
  });

  return h.div.children(
    input.label(h.label).class("block text-sm font-medium text-gray-700 mb-1").children(config.labelText),
    input.input
      .attr("autocomplete", config.autocomplete)
      .class(
        clsx(
          "w-full px-4 py-2 border rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500",
          "disabled:bg-gray-100 disabled:text-gray-500",
          Field.isInvalid(config.field) ? "border-red-500" : "border-gray-300",
        ),
      ),
    Field.match(config.field, {
      onNotValidated: () => null,
      onValidating: () => null,
      onValid: () => null,
      onInvalid: (invalid) =>
        input.description(h.p).class("text-red-700 text-sm mt-1").children(Array.headNonEmpty(invalid.errors)),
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

const SubmitButton = (h: H, options: { readonly label: string; readonly isBusy: boolean }) =>
  Button(h, { type: "submit", isDisabled: options.isBusy })
    .attr("aria-busy", options.isBusy ? "true" : "false")
    .class(primaryButtonClass(options.isBusy))
    .children(options.label);

const ActionButton = (h: H, options: { readonly label: string; readonly onClick: Message }) =>
  Button(h, { onClick: options.onClick }).class(secondaryButtonClass).children(options.label);

const Notice = (
  h: H,
  options: { readonly tone: "info" | "success" | "error"; readonly content: View.Children<Message, never> },
) =>
  h.div
    .attr("role", options.tone === "error" ? "alert" : "status")
    .class(
      clsx(
        "p-4 border rounded-lg text-sm space-y-2",
        options.tone === "error" && "bg-red-50 border-red-200 text-red-800",
        options.tone === "info" && "bg-blue-50 border-blue-200 text-blue-800",
        options.tone === "success" && "bg-green-50 border-green-200 text-green-900",
      ),
    )
    .children(options.content);

const Card = (h: H, content: View.Children<Message, never>) =>
  h.section.class("bg-white rounded-xl shadow-sm border border-gray-200 p-6 sm:p-8 space-y-6").children(content);

const Heading = (h: H, text: string) => h.h1.class("text-2xl font-bold text-gray-900").children(text);

const UserId = (h: H, id: string) => h.code.class("font-mono text-sm break-all bg-white/70 rounded px-1").children(id);

const LoginNotice = (h: H, login: Model.Login) =>
  Model.LoginRequest.match(login.request, {
    Idle: () => null,
    Sending: () => null,
    Sent: (sent) =>
      Notice(h, {
        tone: "info",
        content: [
          h.p.children(`We asked for a sign-in link for ${sent.email}.`),
          h.p.children("Open it in this browser to continue. If nothing arrives, check the address and try again."),
        ],
      }),
    Refused: () => Notice(h, { tone: "error", content: ["This browser is not allowed to sign in to the backoffice."] }),
    Unavailable: () =>
      Notice(h, { tone: "error", content: ["Sign-in is unavailable right now. Try again in a moment."] }),
  });

const SignedOutView = (h: H, signedOut: SignedOut) => {
  const isSending = Model.LoginRequest.guards.Sending(signedOut.login.request);

  return Card(h, [
    Heading(h, "Sign in"),
    signedOut.ended ? Notice(h, { tone: "info", content: ["Your session ended. Sign in again to continue."] }) : null,
    LoginNotice(h, signedOut.login),
    h.form
      .class("space-y-6")
      .on("submit", Message.SubmittedLogin())
      .attr("novalidate", "")
      .children(
        FieldView(h, {
          id: "login-email",
          labelText: "Email",
          field: signedOut.login.email,
          onUpdate: (value) => Message.ChangedLoginEmail({ value }),
          type: "email",
          autocomplete: "email",
          isDisabled: isSending,
        }),
        SubmitButton(h, { label: isSending ? "Sending link…" : "Email me a sign-in link", isBusy: isSending }),
      ),
  ]);
};

const CreationResult = (h: H, form: Model.EmployeeForm) =>
  Model.Creation.match(form.creation, {
    Idle: () => null,
    Creating: () => null,
    Created: (created) =>
      Notice(h, {
        tone: "success",
        content: [
          h.p.class("font-semibold").children("Account created"),
          h.dl
            .class("grid grid-cols-1 sm:grid-cols-[8rem_1fr] gap-x-4 gap-y-1")
            .children(
              h.dt.class("font-medium").children("Name"),
              h.dd.class("break-words").children(created.account.name),
              h.dt.class("font-medium").children("Email"),
              h.dd.class("break-all").children(created.account.email),
              h.dt.class("font-medium").children("User ID"),
              h.dd.children(UserId(h, created.account.userId)),
            ),
          h.p.children("No email was sent to this address. The account has no backoffice access."),
        ],
      }),
    Duplicate: (duplicate) =>
      Notice(h, {
        tone: "info",
        content: [
          h.p.class("font-semibold").children(`An account already uses ${normalizeEmail(duplicate.email)}`),
          h.p.children("Existing user ID: ", UserId(h, duplicate.userId)),
          h.p.children("Nothing was changed."),
        ],
      }),
    Rejected: () =>
      Notice(h, { tone: "error", content: ["The account could not be created. Check the name and email."] }),
    Uncertain: (uncertain) =>
      Notice(h, {
        tone: "error",
        content: [
          h.p
            .class("font-semibold")
            .children(`We could not confirm whether the account for ${normalizeEmail(uncertain.email)} was created.`),
          h.p.children(
            "Create it again with the same email. If the first attempt went through, you will see the existing account instead.",
          ),
        ],
      }),
  });

const SignedInView = (h: H, signedIn: SignedIn) => {
  const isCreating = Model.Creation.guards.Creating(signedIn.form.creation);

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
            field: signedIn.form.name,
            onUpdate: (value) => Message.ChangedEmployeeName({ value }),
            type: "text",
            autocomplete: "off",
            isDisabled: isCreating,
          }),
          FieldView(h, {
            id: "employee-email",
            labelText: "Email",
            field: signedIn.form.email,
            onUpdate: (value) => Message.ChangedEmployeeEmail({ value }),
            type: "email",
            autocomplete: "off",
            isDisabled: isCreating,
          }),
          SubmitButton(h, { label: isCreating ? "Creating account…" : "Create account", isBusy: isCreating }),
        ),
      h.div.attr("aria-live", "polite").children(CreationResult(h, signedIn.form)),
    ]),
    h.section
      .class("text-sm text-gray-600 px-1")
      .children(
        h.p.children(
          "Signed in as ",
          h.span.class("font-medium text-gray-900 break-all").children(signedIn.identity.email),
        ),
      ),
  );
};

const MessageView = (
  h: H,
  options: {
    readonly title: string;
    readonly body: string;
    readonly actions: View.Children<Message, never>;
    readonly tone: "info" | "error";
  },
) =>
  Card(h, [
    Heading(h, options.title),
    Notice(h, { tone: options.tone, content: [options.body] }),
    Array.isReadonlyArrayNonEmpty(options.actions)
      ? h.div.class("flex flex-wrap gap-3").children(options.actions)
      : null,
  ]);

const StatusView = (h: H, text: string) => h.p.attr("role", "status").class("text-gray-600").children(text);

const Header = (h: H, session: Model.Session) =>
  h.header
    .class("bg-white border-b border-gray-200")
    .children(
      h.div
        .class("max-w-3xl mx-auto px-4 py-4 flex flex-wrap items-center justify-between gap-3")
        .children(
          h.p.class("font-semibold text-gray-900").children("Pourover backoffice"),
          Model.Session.guards.SignedIn(session)
            ? ActionButton(h, { label: "Sign out", onClick: Message.ClickedSignOut() })
            : null,
        ),
    );

const Content = (h: H, session: Model.Session) =>
  Model.Session.match(session, {
    Loading: () => StatusView(h, "Checking your session…"),
    SignedOut: (signedOut) => SignedOutView(h, signedOut),
    Denied: () =>
      MessageView(h, {
        title: "No backoffice access",
        body: "This account cannot use the backoffice. Sign out and sign in with the owner's account.",
        actions: [
          ActionButton(h, { label: "Sign out", onClick: Message.ClickedSignOut() }),
          ActionButton(h, { label: "Try again", onClick: Message.ClickedRetry() }),
        ],
        tone: "error",
      }),
    Unavailable: () =>
      MessageView(h, {
        title: "Backoffice unavailable",
        body: "We could not check your session. Try again in a moment.",
        actions: [ActionButton(h, { label: "Try again", onClick: Message.ClickedRetry() })],
        tone: "error",
      }),
    SigningOut: () => StatusView(h, "Signing out…"),
    SignOutUnconfirmed: () =>
      MessageView(h, {
        title: "Sign-out not confirmed",
        body: "We could not confirm that you signed out. Try again before you leave this browser.",
        actions: [ActionButton(h, { label: "Sign out again", onClick: Message.ClickedSignOut() })],
        tone: "error",
      }),
    SignedIn: (signedIn) => SignedInView(h, signedIn),
  });

/** Returns the browser document title for the current backoffice `session` state. */
export const title = (session: Model.Session): string =>
  Model.Session.match(session, {
    Loading: () => "Backoffice",
    SignedOut: () => "Sign in · Backoffice",
    Denied: () => "No access · Backoffice",
    Unavailable: () => "Unavailable · Backoffice",
    SigningOut: () => "Signing out · Backoffice",
    SignOutUnconfirmed: () => "Sign-out not confirmed · Backoffice",
    SignedIn: () => "Employee accounts · Backoffice",
  });

/** Renders the backoffice shell and active session screen for `model`. */
export const view = (h: H, model: Model.Model) =>
  h.div
    .class("min-h-screen bg-gray-50")
    .children(
      Header(h, model.session),
      h.main.class("max-w-3xl mx-auto px-4 py-8").children(Content(h, model.session)),
    );
