import * as String from "effect/String";
import type * as Types from "effect/Types";
import { UrlRequest } from "foldkit/navigation";
import { modifyFields } from "foldkit/struct";
import { toString as urlToString } from "foldkit/url";

import { ApplicationBlock } from "./block.ts";
import { CreateEmployee, LoadExternal, LoadIdentity, NavigateInternal, SendMagicLink, SignOut } from "./command.ts";
import { ApplicationComposition } from "./composition.ts";
import { isEmployeeFormValid, isLoginValid, validateEmployeeEmail, validateLoginEmail, validateName } from "./form.ts";
import { initEmployeeForm, initLogin } from "./init.ts";
import { CreationProblem, IdentityProblem, LoginProblem } from "./message.ts";
import { Creation, type EmployeeForm, type Login, LoginRequest, type Model, Session } from "./model.ts";

const { makeCommandsStep, makeNoopStep } = ApplicationBlock;

type SignedIn = Types.ExtractTag<Session, "SignedIn">;

type SignedOut = Types.ExtractTag<Session, "SignedOut">;

const withSession = (model: Model, session: Session): Model => modifyFields(model, { session: () => session });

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
      withForm(model, session, modifyFields(session.form, { creation: () => Creation.Duplicate({ email, userId }) })),
    Rejected: () => withForm(model, session, modifyFields(session.form, { creation: () => Creation.Rejected() })),
    Uncertain: () =>
      withForm(model, session, modifyFields(session.form, { creation: () => Creation.Uncertain({ email }) })),
    SignedOut: () => withSession(model, signedOut(true)),
    Denied: () => withSession(model, Session.Denied()),
  });

export const update = ApplicationComposition.makeUpdate({
  ClickedLink: makeCommandsStep.fromMessage(({ request }) =>
    UrlRequest.match(request, {
      Internal: ({ url }) => [NavigateInternal({ url: urlToString(url) })],
      External: ({ href }) => [LoadExternal({ href })],
    }),
  ),

  ChangedUrl: makeNoopStep(),
  CompletedNavigateInternal: makeNoopStep(),
  CompletedLoadExternal: makeNoopStep(),

  SucceededLoadIdentity: (model, { identity }) => ({
    model: Session.guards.Loading(model.session)
      ? withSession(model, Session.SignedIn({ identity, form: initEmployeeForm() }))
      : model,
  }),

  FailedLoadIdentity: (model, { problem }) => ({
    model: Session.guards.Loading(model.session)
      ? withSession(
          model,
          IdentityProblem.match(problem, {
            SignedOut: () => signedOut(false),
            Denied: () => Session.Denied(),
            Unavailable: () => Session.Unavailable(),
          }),
        )
      : model,
  }),

  ClickedRetry: (model) =>
    Session.guards.Unavailable(model.session) || Session.guards.Denied(model.session)
      ? { model: withSession(model, Session.Loading()), commands: [LoadIdentity()] }
      : { model },

  ChangedLoginEmail: (model, { value }) => {
    const { session } = model;

    if (!Session.guards.SignedOut(session) || isSending(session.login)) {
      return { model };
    }

    return {
      model: withLogin(model, session, { email: validateLoginEmail(value), request: LoginRequest.Idle() }),
    };
  },

  SubmittedLogin: (model) => {
    const { session } = model;

    if (!Session.guards.SignedOut(session) || isSending(session.login)) {
      return { model };
    }

    const email = validateLoginEmail(session.login.email.value);
    const login = { email, request: session.login.request };

    if (!isLoginValid(login)) {
      return { model: withLogin(model, session, login) };
    }

    return {
      model: withLogin(model, session, { email, request: LoginRequest.Sending() }),
      commands: [SendMagicLink({ email: String.trim(email.value) })],
    };
  },

  SucceededSendMagicLink: (model, { email }) => {
    const { session } = model;

    if (!Session.guards.SignedOut(session) || !isSending(session.login)) {
      return { model };
    }

    return {
      model: withLogin(model, session, modifyFields(session.login, { request: () => LoginRequest.Sent({ email }) })),
    };
  },

  FailedSendMagicLink: (model, { problem }) => {
    const { session } = model;

    if (!Session.guards.SignedOut(session) || !isSending(session.login)) {
      return { model };
    }

    const request = LoginProblem.match(problem, {
      Refused: () => LoginRequest.Refused(),
      Unavailable: () => LoginRequest.Unavailable(),
    });

    return { model: withLogin(model, session, modifyFields(session.login, { request: () => request })) };
  },

  ChangedEmployeeName: (model, { value }) => {
    const { session } = model;

    if (!Session.guards.SignedIn(session) || isCreating(session.form)) {
      return { model };
    }

    return {
      model: withForm(
        model,
        session,
        modifyFields(session.form, { name: () => validateName(value), creation: () => Creation.Idle() }),
      ),
    };
  },

  ChangedEmployeeEmail: (model, { value }) => {
    const { session } = model;

    if (!Session.guards.SignedIn(session) || isCreating(session.form)) {
      return { model };
    }

    return {
      model: withForm(
        model,
        session,
        modifyFields(session.form, { email: () => validateEmployeeEmail(value), creation: () => Creation.Idle() }),
      ),
    };
  },

  SubmittedEmployee: (model) => {
    const { session } = model;

    if (!Session.guards.SignedIn(session) || isCreating(session.form)) {
      return { model };
    }

    const form = modifyFields(session.form, {
      name: (name) => validateName(name.value),
      email: (email) => validateEmployeeEmail(email.value),
    });

    if (!isEmployeeFormValid(form)) {
      return { model: withForm(model, session, form) };
    }

    const email = form.email.value;

    return {
      model: withForm(model, session, modifyFields(form, { creation: () => Creation.Creating({ email }) })),
      commands: [CreateEmployee({ name: form.name.value, email })],
    };
  },

  SucceededCreateEmployee: (model, { email, account }) => {
    const { session } = model;

    if (!Session.guards.SignedIn(session) || !isAwaiting(session.form, email)) {
      return { model };
    }

    return {
      model: withForm(
        model,
        session,
        modifyFields(initEmployeeForm(), { creation: () => Creation.Created({ account }) }),
      ),
    };
  },

  FailedCreateEmployee: (model, { email, problem }) => {
    const { session } = model;

    if (!Session.guards.SignedIn(session) || !isAwaiting(session.form, email)) {
      return { model };
    }

    return { model: failedCreation(model, session, problem, email) };
  },

  ClickedSignOut: (model) =>
    Session.guards.SignedIn(model.session) ||
    Session.guards.Denied(model.session) ||
    Session.guards.SignOutUnconfirmed(model.session)
      ? { model: withSession(model, Session.SigningOut()), commands: [SignOut()] }
      : { model },

  SucceededSignOut: (model) => ({
    model: Session.guards.SigningOut(model.session) ? withSession(model, signedOut(false)) : model,
  }),

  FailedSignOut: (model) => ({
    model: Session.guards.SigningOut(model.session) ? withSession(model, Session.SignOutUnconfirmed()) : model,
  }),
});
