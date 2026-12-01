import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { FieldValidation } from "foldkit";
import { Valid } from "foldkit/fieldValidation";
import { Command, given, message, model, story } from "foldkit/story";
import { modifyFields } from "foldkit/struct";
import { describe, expect } from "vitest";

import { it } from "@effect/vitest";

import { EmployeeAccount } from "@pourover/auth/BackofficeRpcs";

import { CreateEmployee, LoadIdentity, SendMagicLink, SignOut } from "./command.ts";
import { ApplicationBlock, layer } from "./index.ts";
import { initEmployeeForm, initLogin } from "./init.ts";
import { CreationProblem, IdentityProblem, Message } from "./message.ts";
import { Creation, type EmployeeForm, LoginRequest, type Model, Session } from "./model.ts";

const subject = { block: ApplicationBlock, layer };

const owner = { userId: "u-owner", email: "owner@example.test" };

// oxlint-disable-next-line effecttsgo/schema-sync -- decodes a literal this module writes, once at module load, into a fixture that several story steps embed in Messages and Models built outside any Effect
const account = Schema.decodeSync(EmployeeAccount)({
  userId: "u-ada",
  name: "Ada Lovelace",
  email: "ada@example.test",
  role: "client",
  emailVerified: false,
  status: "created",
});

const signedIn = (form: EmployeeForm = initEmployeeForm()): Model => ({
  session: Session.SignedIn({ identity: owner, form }),
});

const filled = modifyFields(initEmployeeForm(), {
  name: () => Valid({ value: "Ada Lovelace" }),
  email: () => Valid({ value: "Ada@Example.test" }),
});

const creating = modifyFields(filled, { creation: () => Creation.Creating({ email: "Ada@Example.test" }) });

const loading: Model = { session: Session.Loading() };

const formOf = (next: Model) => (Session.guards.SignedIn(next.session) ? next.session.form : undefined);

describe("identity", () => {
  it.effect("only a pending check opens the owner's page", () =>
    Effect.gen(function* () {
      yield* story(
        subject,
        given(loading),
        message(Message.SucceededLoadIdentity({ identity: owner })),
        model((next) => {
          expect(next).toStrictEqual(signedIn());
        }),
      );

      yield* story(
        subject,
        given({ session: Session.SigningOut() }),
        message(Message.SucceededLoadIdentity({ identity: owner })),
        model((next) => {
          expect(next.session).toStrictEqual(Session.SigningOut());
        }),
      );
    }),
  );

  it.effect.each<readonly [typeof IdentityProblem.Type, Session]>([
    [IdentityProblem.SignedOut(), Session.SignedOut({ login: initLogin(), ended: false })],
    [IdentityProblem.Denied(), Session.Denied()],
    [IdentityProblem.Unavailable(), Session.Unavailable()],
  ])("a failed check %j shows %j", ([problem, session]) =>
    story(
      subject,
      given(loading),
      message(Message.FailedLoadIdentity({ problem })),
      model((next) => {
        expect(next.session).toStrictEqual(session);
      }),
    ),
  );

  it.effect("retrying an unavailable check asks again", () =>
    story(
      subject,
      given({ session: Session.Unavailable() }),
      message(Message.ClickedRetry()),
      model((next) => {
        expect(next.session).toStrictEqual(Session.Loading());
      }),
      Command.expectExact(LoadIdentity()),
      Command.resolve(LoadIdentity, Message.SucceededLoadIdentity({ identity: owner })),
    ),
  );
});

describe("login", () => {
  it.effect("an invalid email shows its error and sends nothing", () =>
    story(
      subject,
      given({ session: Session.SignedOut({ login: initLogin(), ended: false }) }),
      message(Message.SubmittedLogin()),
      model((next) => {
        expect(Session.guards.SignedOut(next.session) && FieldValidation.isInvalid(next.session.login.email)).toBe(
          true,
        );
      }),
      Command.expectNone(),
    ),
  );

  it.effect("a valid email asks for one link at a time and reports that it was requested", () =>
    story(
      subject,
      given({ session: Session.SignedOut({ login: initLogin(), ended: true }) }),
      message(Message.ChangedLoginEmail({ value: "owner@example.test" })),
      message(Message.SubmittedLogin()),
      message(Message.SubmittedLogin()),
      Command.expectExact(SendMagicLink({ email: "owner@example.test" })),
      Command.resolve(SendMagicLink, Message.SucceededSendMagicLink({ email: "owner@example.test" })),
      model((next) => {
        expect(next.session).toMatchObject({ login: { request: LoginRequest.Sent({ email: "owner@example.test" }) } });
      }),
    ),
  );
});

describe("employee creation", () => {
  it.effect("an empty form shows both errors and creates nothing", () =>
    story(
      subject,
      given(signedIn()),
      message(Message.SubmittedEmployee()),
      model((next) => {
        const form = formOf(next);

        expect(
          Array.map([form?.name, form?.email], (field) => field !== undefined && FieldValidation.isInvalid(field)),
        ).toStrictEqual([true, true]);
      }),
      Command.expectNone(),
    ),
  );

  it.effect("a 65-character name is refused before any request", () =>
    story(
      subject,
      given(signedIn()),
      message(Message.ChangedEmployeeName({ value: String.repeat(65)("x") })),
      message(Message.ChangedEmployeeEmail({ value: "ada@example.test" })),
      message(Message.SubmittedEmployee()),
      model((next) => {
        const name = formOf(next)?.name;

        expect(
          name === undefined
            ? []
            : FieldValidation.match(name, {
                onNotValidated: () => [],
                onValidating: () => [],
                onValid: () => [],
                onInvalid: ({ errors }) => errors,
              }),
        ).toStrictEqual(["Name must be at most 64 characters"]);
      }),
      Command.expectNone(),
    ),
  );

  it.effect("a second submit while one is in flight sends nothing more, and the result shows the user ID", () =>
    story(
      subject,
      given(signedIn(filled)),
      message(Message.SubmittedEmployee()),
      message(Message.SubmittedEmployee()),
      message(Message.ChangedEmployeeEmail({ value: "other@example.test" })),
      Command.expectExact(CreateEmployee({ name: "Ada Lovelace", email: "Ada@Example.test" })),
      Command.resolve(CreateEmployee, Message.SucceededCreateEmployee({ email: "Ada@Example.test", account })),
      model((next) => {
        expect(formOf(next)).toStrictEqual(
          modifyFields(initEmployeeForm(), { creation: () => Creation.Created({ account }) }),
        );
      }),
    ),
  );

  it.effect("a duplicate keeps the form and shows the existing user ID", () =>
    story(
      subject,
      given(signedIn(creating)),
      message(
        Message.FailedCreateEmployee({
          email: "Ada@Example.test",
          problem: CreationProblem.Duplicate({ userId: "u-existing" }),
        }),
      ),
      model((next) => {
        expect(formOf(next)).toStrictEqual(
          modifyFields(filled, {
            creation: () => Creation.Duplicate({ email: "Ada@Example.test", userId: "u-existing" }),
          }),
        );
      }),
    ),
  );

  it.effect("an uncertain write keeps the name and email, and a retry sends the same email again", () =>
    story(
      subject,
      given(signedIn(creating)),
      message(Message.FailedCreateEmployee({ email: "Ada@Example.test", problem: CreationProblem.Uncertain() })),
      model((next) => {
        expect(formOf(next)).toStrictEqual(
          modifyFields(filled, { creation: () => Creation.Uncertain({ email: "Ada@Example.test" }) }),
        );
      }),
      message(Message.SubmittedEmployee()),
      Command.expectExact(CreateEmployee({ name: "Ada Lovelace", email: "Ada@Example.test" })),
      Command.resolve(
        CreateEmployee,
        Message.FailedCreateEmployee({
          email: "Ada@Example.test",
          problem: CreationProblem.Duplicate({ userId: "u-ada" }),
        }),
      ),
    ),
  );

  it.effect.each<readonly [typeof CreationProblem.Type, Session]>([
    [CreationProblem.SignedOut(), Session.SignedOut({ login: initLogin(), ended: true })],
    [CreationProblem.Denied(), Session.Denied()],
  ])("a refusal %j removes the owner's page", ([problem, session]) =>
    story(
      subject,
      given(signedIn(creating)),
      message(Message.FailedCreateEmployee({ email: "Ada@Example.test", problem })),
      model((next) => {
        expect(next.session).toStrictEqual(session);
      }),
    ),
  );

  it.effect("signing out while a creation is in flight ignores its late reply", () =>
    story(
      subject,
      given(signedIn(creating)),
      message(Message.ClickedSignOut()),
      Command.expectExact(SignOut()),
      message(Message.SucceededCreateEmployee({ email: "Ada@Example.test", account })),
      model((next) => {
        expect(next.session).toStrictEqual(Session.SigningOut());
      }),
      Command.resolve(SignOut, Message.SucceededSignOut()),
      model((next) => {
        expect(next.session).toStrictEqual(Session.SignedOut({ login: initLogin(), ended: false }));
      }),
      message(Message.SucceededLoadIdentity({ identity: owner })),
      model((next) => {
        expect(Session.guards.SignedIn(next.session)).toBe(false);
      }),
    ),
  );

  it.effect("an unconfirmed sign-out never shows the owner's page again", () =>
    story(
      subject,
      given(signedIn()),
      message(Message.ClickedSignOut()),
      Command.resolve(SignOut, Message.FailedSignOut()),
      model((next) => {
        expect(next.session).toStrictEqual(Session.SignOutUnconfirmed());
      }),
      message(Message.ClickedRetry()),
      model((next) => {
        expect(next.session).toStrictEqual(Session.SignOutUnconfirmed());
      }),
      Command.expectNone(),
    ),
  );
});
