import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { describe, expect } from "vitest";

import * as Story from "@effect/ui/testing/Story";
import * as UiStruct from "@effect/ui/UiStruct";
import { it } from "@effect/vitest";

import { EmployeeAccount } from "@pourover/auth/BackofficeRpcs";
import { Valid, isInvalid, match } from "@pourover/ui-www/Field";

import { AppNoDeps } from "./App.ts";
import { CreateEmployee, LoadIdentity, SendMagicLink, SignOut } from "./command.ts";
import { CreationProblem, IdentityProblem, Message } from "./message.ts";
import {
  Creation,
  type EmployeeForm,
  LoginRequest,
  type Model,
  Session,
  initEmployeeForm,
  initLogin,
} from "./model.ts";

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

const filled = UiStruct.evolve(initEmployeeForm(), {
  name: Valid({ value: "Ada Lovelace" }),
  email: Valid({ value: "Ada@Example.test" }),
});

const creating = UiStruct.evolve(filled, { creation: Creation.Creating({ email: "Ada@Example.test" }) });

const loading: Model = { session: Session.Loading() };

const formOf = (next: Model) => (Session.guards.SignedIn(next.session) ? next.session.form : undefined);

const story = Story.make(AppNoDeps, {});

describe("identity", () => {
  it.effect("only a pending check opens the owner's page", () =>
    Effect.gen(function* () {
      const pending = yield* story;

      pending.given(loading).send(Message.SucceededLoadIdentity({ identity: owner }));

      expect(pending.model).toStrictEqual(signedIn());

      const signingOut = yield* story;

      signingOut.given({ session: Session.SigningOut() }).send(Message.SucceededLoadIdentity({ identity: owner }));

      expect(signingOut.model.session).toStrictEqual(Session.SigningOut());
    }),
  );

  it.effect.each<readonly [typeof IdentityProblem.Type, Session]>([
    [IdentityProblem.SignedOut(), Session.SignedOut({ login: initLogin(), ended: false })],
    [IdentityProblem.Denied(), Session.Denied()],
    [IdentityProblem.Unavailable(), Session.Unavailable()],
  ])("a failed check %j shows %j", ([problem, session]) =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loading).send(Message.FailedLoadIdentity({ problem }));

      expect(s.model.session).toStrictEqual(session);
    }),
  );

  it.effect("retrying an unavailable check asks again", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given({ session: Session.Unavailable() }).send(Message.ClickedRetry());

      expect(s.model.session).toStrictEqual(Session.Loading());

      s.expectExact(LoadIdentity.make()).resolve(LoadIdentity, Message.SucceededLoadIdentity({ identity: owner }));
    }),
  );
});

describe("login", () => {
  it.effect("an invalid email shows its error and sends nothing", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given({ session: Session.SignedOut({ login: initLogin(), ended: false }) }).send(Message.SubmittedLogin());

      expect(Session.guards.SignedOut(s.model.session) && isInvalid(s.model.session.login.email)).toBe(true);

      s.expectNone();
    }),
  );

  it.effect("a valid email asks for one link at a time and reports that it was requested", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given({ session: Session.SignedOut({ login: initLogin(), ended: true }) })
        .send(Message.ChangedLoginEmail({ value: "owner@example.test" }))
        .send(Message.SubmittedLogin())
        .keepPending(SendMagicLink)
        .send(Message.SubmittedLogin())
        .expectExact(SendMagicLink.make({ email: "owner@example.test" }))
        .resolve(SendMagicLink, Message.SucceededSendMagicLink({ email: "owner@example.test" }));

      expect(s.model.session).toMatchObject({ login: { request: LoginRequest.Sent({ email: "owner@example.test" }) } });
    }),
  );
});

describe("employee creation", () => {
  it.effect("an empty form shows both errors and creates nothing", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(signedIn()).send(Message.SubmittedEmployee());

      const form = formOf(s.model);

      expect(Array.map([form?.name, form?.email], (field) => field !== undefined && isInvalid(field))).toStrictEqual([
        true,
        true,
      ]);

      s.expectNone();
    }),
  );

  it.effect("a 65-character name is refused before any request", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(signedIn())
        .send(Message.ChangedEmployeeName({ value: String.repeat(65)("x") }))
        .send(Message.ChangedEmployeeEmail({ value: "ada@example.test" }))
        .send(Message.SubmittedEmployee());

      const name = formOf(s.model)?.name;

      expect(
        name === undefined
          ? []
          : match(name, {
              onNotValidated: () => [],
              onValidating: () => [],
              onValid: () => [],
              onInvalid: ({ errors }) => errors,
            }),
      ).toStrictEqual(["Name must be at most 64 characters"]);

      s.expectNone();
    }),
  );

  it.effect("a second submit while one is in flight sends nothing more, and the result shows the user ID", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(signedIn(filled))
        .send(Message.SubmittedEmployee())
        .keepPending(CreateEmployee)
        .send(Message.SubmittedEmployee())
        .send(Message.ChangedEmployeeEmail({ value: "other@example.test" }))
        .expectExact(CreateEmployee.make({ name: "Ada Lovelace", email: "Ada@Example.test" }))
        .resolve(CreateEmployee, Message.SucceededCreateEmployee({ email: "Ada@Example.test", account }));

      expect(formOf(s.model)).toStrictEqual(
        UiStruct.evolve(initEmployeeForm(), { creation: Creation.Created({ account }) }),
      );
    }),
  );

  it.effect("a duplicate keeps the form and shows the existing user ID", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(signedIn(creating)).send(
        Message.FailedCreateEmployee({
          email: "Ada@Example.test",
          problem: CreationProblem.Duplicate({ userId: "u-existing" }),
        }),
      );

      expect(formOf(s.model)).toStrictEqual(
        UiStruct.evolve(filled, {
          creation: Creation.Duplicate({ email: "Ada@Example.test", userId: "u-existing" }),
        }),
      );
    }),
  );

  it.effect("an uncertain write keeps the name and email, and a retry sends the same email again", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(signedIn(creating)).send(
        Message.FailedCreateEmployee({ email: "Ada@Example.test", problem: CreationProblem.Uncertain() }),
      );

      expect(formOf(s.model)).toStrictEqual(
        UiStruct.evolve(filled, { creation: Creation.Uncertain({ email: "Ada@Example.test" }) }),
      );

      s.send(Message.SubmittedEmployee())
        .expectExact(CreateEmployee.make({ name: "Ada Lovelace", email: "Ada@Example.test" }))
        .resolve(
          CreateEmployee,
          Message.FailedCreateEmployee({
            email: "Ada@Example.test",
            problem: CreationProblem.Duplicate({ userId: "u-ada" }),
          }),
        );
    }),
  );

  it.effect.each<readonly [typeof CreationProblem.Type, Session]>([
    [CreationProblem.SignedOut(), Session.SignedOut({ login: initLogin(), ended: true })],
    [CreationProblem.Denied(), Session.Denied()],
  ])("a refusal %j removes the owner's page", ([problem, session]) =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(signedIn(creating)).send(Message.FailedCreateEmployee({ email: "Ada@Example.test", problem }));

      expect(s.model.session).toStrictEqual(session);
    }),
  );

  it.effect("signing out while a creation is in flight ignores its late reply", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(signedIn(creating))
        .send(Message.ClickedSignOut())
        .expectExact(SignOut.make())
        .keepPending(SignOut)
        .send(Message.SucceededCreateEmployee({ email: "Ada@Example.test", account }));

      expect(s.model.session).toStrictEqual(Session.SigningOut());

      s.resolve(SignOut, Message.SucceededSignOut());

      expect(s.model.session).toStrictEqual(Session.SignedOut({ login: initLogin(), ended: false }));

      s.send(Message.SucceededLoadIdentity({ identity: owner }));

      expect(Session.guards.SignedIn(s.model.session)).toBe(false);
    }),
  );

  it.effect("an unconfirmed sign-out never shows the owner's page again", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(signedIn()).send(Message.ClickedSignOut()).resolve(SignOut, Message.FailedSignOut());

      expect(s.model.session).toStrictEqual(Session.SignOutUnconfirmed());

      s.send(Message.ClickedRetry());

      expect(s.model.session).toStrictEqual(Session.SignOutUnconfirmed());

      s.expectNone();
    }),
  );
});

describe("start", () => {
  it.effect("opens on the session check and asks for the owner's identity", () =>
    Effect.gen(function* () {
      const s = yield* story;

      expect(s.model).toStrictEqual(loading);

      s.expectExact(LoadIdentity.make()).resolve(LoadIdentity, Message.SucceededLoadIdentity({ identity: owner }));

      expect(s.model).toStrictEqual(signedIn());
    }),
  );
});
