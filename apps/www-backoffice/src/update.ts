import * as String from "effect/String";
import type * as Types from "effect/Types";

import type * as Component from "@effect/ui/Component";
import * as UiStruct from "@effect/ui/UiStruct";

import { CreateEmployee, LoadIdentity, SendMagicLink, SignOut } from "./command.ts";
import { isEmployeeFormValid, isLoginValid, validateEmployeeEmail, validateLoginEmail, validateName } from "./form.ts";
import { CreationProblem, IdentityProblem, LoginProblem, Message } from "./message.ts";
import {
  Creation,
  type EmployeeForm,
  type Login,
  LoginRequest,
  type Model,
  Session,
  initEmployeeForm,
  initLogin,
} from "./model.ts";

type Update = Component.Update<Model, Message, never, {}>;

type SignedIn = Types.ExtractTag<Session, "SignedIn">;

type SignedOut = Types.ExtractTag<Session, "SignedOut">;

const withSession = (model: Model, session: Session): Model => UiStruct.evolve(model, { session });

const signedOut = (ended: boolean) => Session.SignedOut({ login: initLogin(), ended });

const withLogin = (model: Model, session: SignedOut, login: Login): Model =>
  withSession(model, Session.SignedOut({ login, ended: session.ended }));

const withForm = (model: Model, session: SignedIn, form: EmployeeForm): Model =>
  withSession(model, Session.SignedIn({ identity: session.identity, form }));

const isSending = (login: Login) => LoginRequest.guards.Sending(login.request);

const isCreating = (form: EmployeeForm) => Creation.guards.Creating(form.creation);

const isAwaiting = (form: EmployeeForm, email: string) =>
  Creation.guards.Creating(form.creation) && form.creation.email === email;

const failedCreation = (model: Model, session: SignedIn, problem: typeof CreationProblem.Type, email: string): Model =>
  CreationProblem.match(problem, {
    Duplicate: ({ userId }) =>
      withForm(model, session, UiStruct.evolve(session.form, { creation: Creation.Duplicate({ email, userId }) })),
    Rejected: () => withForm(model, session, UiStruct.evolve(session.form, { creation: Creation.Rejected() })),
    Uncertain: () =>
      withForm(model, session, UiStruct.evolve(session.form, { creation: Creation.Uncertain({ email }) })),
    SignedOut: () => withSession(model, signedOut(true)),
    Denied: () => withSession(model, Session.Denied()),
  });

export const update = ($: Update, message: Message) =>
  Message.match(message, {
    SucceededLoadIdentity: ({ identity }) =>
      Session.guards.Loading($.model.session)
        ? withSession($.model, Session.SignedIn({ identity, form: initEmployeeForm() }))
        : $.model,

    FailedLoadIdentity: ({ problem }) =>
      Session.guards.Loading($.model.session)
        ? withSession(
            $.model,
            IdentityProblem.match(problem, {
              SignedOut: () => signedOut(false),
              Denied: () => Session.Denied(),
              Unavailable: () => Session.Unavailable(),
            }),
          )
        : $.model,

    ClickedRetry: () =>
      Session.guards.Unavailable($.model.session) || Session.guards.Denied($.model.session)
        ? $.set(withSession($.model, Session.Loading())).run(LoadIdentity.make())
        : $.model,

    ChangedLoginEmail: ({ value }) => {
      const { session } = $.model;

      if (!Session.guards.SignedOut(session) || isSending(session.login)) {
        return $.model;
      }

      return withLogin($.model, session, { email: validateLoginEmail(value), request: LoginRequest.Idle() });
    },

    SubmittedLogin: () => {
      const { session } = $.model;

      if (!Session.guards.SignedOut(session) || isSending(session.login)) {
        return $.model;
      }

      const email = validateLoginEmail(session.login.email.value);
      const login = { email, request: session.login.request };

      if (!isLoginValid(login)) {
        return withLogin($.model, session, login);
      }

      return $.set(withLogin($.model, session, { email, request: LoginRequest.Sending() })).run(
        SendMagicLink.make({ email: String.trim(email.value) }),
      );
    },

    SucceededSendMagicLink: ({ email }) => {
      const { session } = $.model;

      if (!Session.guards.SignedOut(session) || !isSending(session.login)) {
        return $.model;
      }

      return withLogin($.model, session, UiStruct.evolve(session.login, { request: LoginRequest.Sent({ email }) }));
    },

    FailedSendMagicLink: ({ problem }) => {
      const { session } = $.model;

      if (!Session.guards.SignedOut(session) || !isSending(session.login)) {
        return $.model;
      }

      const request = LoginProblem.match(problem, {
        Refused: () => LoginRequest.Refused(),
        Unavailable: () => LoginRequest.Unavailable(),
      });

      return withLogin($.model, session, UiStruct.evolve(session.login, { request }));
    },

    ChangedEmployeeName: ({ value }) => {
      const { session } = $.model;

      if (!Session.guards.SignedIn(session) || isCreating(session.form)) {
        return $.model;
      }

      return withForm(
        $.model,
        session,
        UiStruct.evolve(session.form, { name: validateName(value), creation: Creation.Idle() }),
      );
    },

    ChangedEmployeeEmail: ({ value }) => {
      const { session } = $.model;

      if (!Session.guards.SignedIn(session) || isCreating(session.form)) {
        return $.model;
      }

      return withForm(
        $.model,
        session,
        UiStruct.evolve(session.form, { email: validateEmployeeEmail(value), creation: Creation.Idle() }),
      );
    },

    SubmittedEmployee: () => {
      const { session } = $.model;

      if (!Session.guards.SignedIn(session) || isCreating(session.form)) {
        return $.model;
      }

      const form = UiStruct.evolve(session.form, {
        name: (name) => validateName(name.value),
        email: (email) => validateEmployeeEmail(email.value),
      });

      if (!isEmployeeFormValid(form)) {
        return withForm($.model, session, form);
      }

      const email = form.email.value;

      return $.set(withForm($.model, session, UiStruct.evolve(form, { creation: Creation.Creating({ email }) }))).run(
        CreateEmployee.make({ name: form.name.value, email }),
      );
    },

    SucceededCreateEmployee: ({ email, account }) => {
      const { session } = $.model;

      if (!Session.guards.SignedIn(session) || !isAwaiting(session.form, email)) {
        return $.model;
      }

      return withForm(
        $.model,
        session,
        UiStruct.evolve(initEmployeeForm(), { creation: Creation.Created({ account }) }),
      );
    },

    FailedCreateEmployee: ({ email, problem }) => {
      const { session } = $.model;

      if (!Session.guards.SignedIn(session) || !isAwaiting(session.form, email)) {
        return $.model;
      }

      return failedCreation($.model, session, problem, email);
    },

    ClickedSignOut: () =>
      Session.guards.SignedIn($.model.session) ||
      Session.guards.Denied($.model.session) ||
      Session.guards.SignOutUnconfirmed($.model.session)
        ? $.set(withSession($.model, Session.SigningOut())).run(SignOut.make())
        : $.model,

    SucceededSignOut: () =>
      Session.guards.SigningOut($.model.session) ? withSession($.model, signedOut(false)) : $.model,

    FailedSignOut: () =>
      Session.guards.SigningOut($.model.session) ? withSession($.model, Session.SignOutUnconfirmed()) : $.model,
  });
