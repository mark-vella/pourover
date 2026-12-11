import * as String from "effect/String";
import type * as Types from "effect/Types";
import type * as Component from "effect/ui/Component";
import * as UiStruct from "effect/ui/UiStruct";

import * as Command from "./command.ts";
import * as Form from "./form.ts";
import * as Message from "./message.ts";
import * as Model from "./model.ts";

type Update = Component.Update<Model.Model, Message.Message, never, {}>;

type SignedIn = Types.ExtractTag<Model.Session, "SignedIn">;

type SignedOut = Types.ExtractTag<Model.Session, "SignedOut">;

const withSession = (model: Model.Model, session: Model.Session): Model.Model => UiStruct.evolve(model, { session });

const withLogin = (
  model: Model.Model,
  next: { readonly session: SignedOut; readonly login: Model.Login },
): Model.Model => withSession(model, Model.Session.SignedOut({ login: next.login, ended: next.session.ended }));

const withForm = (
  model: Model.Model,
  next: { readonly session: SignedIn; readonly form: Model.EmployeeForm },
): Model.Model => withSession(model, Model.Session.SignedIn({ identity: next.session.identity, form: next.form }));

const isSending = (login: Model.Login) => Model.LoginRequest.guards.Sending(login.request);

const isCreating = (form: Model.EmployeeForm) => Model.Creation.guards.Creating(form.creation);

const isAwaiting = (form: Model.EmployeeForm, email: string) =>
  Model.Creation.guards.Creating(form.creation) && form.creation.email === email;

const failedCreation = (
  model: Model.Model,
  failure: { readonly session: SignedIn; readonly problem: Message.CreationProblem; readonly email: string },
): Model.Model =>
  Message.CreationProblem.match(failure.problem, {
    Duplicate: (duplicate) =>
      withForm(model, {
        session: failure.session,
        form: UiStruct.evolve(failure.session.form, {
          creation: Model.Creation.Duplicate({ email: failure.email, userId: duplicate.userId }),
        }),
      }),
    Rejected: () =>
      withForm(model, {
        session: failure.session,
        form: UiStruct.evolve(failure.session.form, { creation: Model.Creation.Rejected() }),
      }),
    Uncertain: () =>
      withForm(model, {
        session: failure.session,
        form: UiStruct.evolve(failure.session.form, { creation: Model.Creation.Uncertain({ email: failure.email }) }),
      }),
    SignedOut: () => withSession(model, Model.Session.SignedOut({ login: Model.initLogin(), ended: true })),
    Denied: () => withSession(model, Model.Session.Denied()),
  });

/** Transitions the backoffice root model and schedules follow-up commands for each dispatched `message`. */
export const update = ($: Update, message: Message.Message) =>
  Message.Message.match(message, {
    SucceededLoadIdentity: (msg) =>
      Model.Session.guards.Loading($.model.session)
        ? withSession($.model, Model.Session.SignedIn({ identity: msg.identity, form: Model.initEmployeeForm() }))
        : $.model,

    FailedLoadIdentity: (msg) =>
      Model.Session.guards.Loading($.model.session)
        ? withSession(
            $.model,
            Message.IdentityProblem.match(msg.problem, {
              SignedOut: () => Model.Session.SignedOut({ login: Model.initLogin(), ended: false }),
              Denied: () => Model.Session.Denied(),
              Unavailable: () => Model.Session.Unavailable(),
            }),
          )
        : $.model,

    ClickedRetry: () =>
      Model.Session.guards.Unavailable($.model.session) || Model.Session.guards.Denied($.model.session)
        ? $.set(withSession($.model, Model.Session.Loading())).run(Command.LoadIdentity.make())
        : $.model,

    ChangedLoginEmail: (msg) => {
      const { session } = $.model;

      if (!Model.Session.guards.SignedOut(session) || isSending(session.login)) {
        return $.model;
      }

      return withLogin($.model, {
        session,
        login: { email: Form.validateLoginEmail(msg.value), request: Model.LoginRequest.Idle() },
      });
    },

    SubmittedLogin: () => {
      const { session } = $.model;

      if (!Model.Session.guards.SignedOut(session) || isSending(session.login)) {
        return $.model;
      }

      const email = Form.validateLoginEmail(session.login.email.value);
      const login = { email, request: session.login.request };

      if (!Form.isLoginValid(login)) {
        return withLogin($.model, { session, login });
      }

      return $.set(withLogin($.model, { session, login: { email, request: Model.LoginRequest.Sending() } })).run(
        Command.SendMagicLink.make({ email: String.trim(email.value) }),
      );
    },

    SucceededSendMagicLink: (msg) => {
      const { session } = $.model;

      if (!Model.Session.guards.SignedOut(session) || !isSending(session.login)) {
        return $.model;
      }

      return withLogin($.model, {
        session,
        login: UiStruct.evolve(session.login, { request: Model.LoginRequest.Sent({ email: msg.email }) }),
      });
    },

    FailedSendMagicLink: (msg) => {
      const { session } = $.model;

      if (!Model.Session.guards.SignedOut(session) || !isSending(session.login)) {
        return $.model;
      }

      const request = Message.LoginProblem.match(msg.problem, {
        Refused: () => Model.LoginRequest.Refused(),
        Unavailable: () => Model.LoginRequest.Unavailable(),
      });

      return withLogin($.model, { session, login: UiStruct.evolve(session.login, { request }) });
    },

    ChangedEmployeeName: (msg) => {
      const { session } = $.model;

      if (!Model.Session.guards.SignedIn(session) || isCreating(session.form)) {
        return $.model;
      }

      return withForm($.model, {
        session,
        form: UiStruct.evolve(session.form, { name: Form.validateName(msg.value), creation: Model.Creation.Idle() }),
      });
    },

    ChangedEmployeeEmail: (msg) => {
      const { session } = $.model;

      if (!Model.Session.guards.SignedIn(session) || isCreating(session.form)) {
        return $.model;
      }

      return withForm($.model, {
        session,
        form: UiStruct.evolve(session.form, {
          email: Form.validateEmployeeEmail(msg.value),
          creation: Model.Creation.Idle(),
        }),
      });
    },

    SubmittedEmployee: () => {
      const { session } = $.model;

      if (!Model.Session.guards.SignedIn(session) || isCreating(session.form)) {
        return $.model;
      }

      const form = UiStruct.evolve(session.form, {
        name: (name) => Form.validateName(name.value),
        email: (email) => Form.validateEmployeeEmail(email.value),
      });

      if (!Form.isEmployeeFormValid(form)) {
        return withForm($.model, { session, form });
      }

      const email = form.email.value;

      return $.set(
        withForm($.model, { session, form: UiStruct.evolve(form, { creation: Model.Creation.Creating({ email }) }) }),
      ).run(Command.CreateEmployee.make({ name: form.name.value, email }));
    },

    SucceededCreateEmployee: (msg) => {
      const { session } = $.model;

      if (!Model.Session.guards.SignedIn(session) || !isAwaiting(session.form, msg.email)) {
        return $.model;
      }

      return withForm($.model, {
        session,
        form: UiStruct.evolve(Model.initEmployeeForm(), { creation: Model.Creation.Created({ account: msg.account }) }),
      });
    },

    FailedCreateEmployee: (msg) => {
      const { session } = $.model;

      if (!Model.Session.guards.SignedIn(session) || !isAwaiting(session.form, msg.email)) {
        return $.model;
      }

      return failedCreation($.model, { session, problem: msg.problem, email: msg.email });
    },

    ClickedSignOut: () =>
      Model.Session.guards.SignedIn($.model.session) ||
      Model.Session.guards.Denied($.model.session) ||
      Model.Session.guards.SignOutUnconfirmed($.model.session)
        ? $.set(withSession($.model, Model.Session.SigningOut())).run(Command.SignOut.make())
        : $.model,

    SucceededSignOut: () =>
      Model.Session.guards.SigningOut($.model.session)
        ? withSession($.model, Model.Session.SignedOut({ login: Model.initLogin(), ended: false }))
        : $.model,

    FailedSignOut: () =>
      Model.Session.guards.SigningOut($.model.session)
        ? withSession($.model, Model.Session.SignOutUnconfirmed())
        : $.model,
  });
