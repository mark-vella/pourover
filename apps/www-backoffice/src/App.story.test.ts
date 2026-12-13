import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as Story from "effect/ui/testing/Story";
import * as UiStruct from "effect/ui/UiStruct";
import { describe, expect } from "vitest";

import { it } from "@effect/vitest";

import { EmployeeAccount } from "@pourover/auth/BackofficeRpcs";
import * as Field from "@pourover/ui-www/Field";

import { AppNoDeps } from "./App.ts";
import * as Command from "./command.ts";
import * as Message from "./message.ts";
import * as Model from "./model.ts";

const owner = { userId: "u-owner", email: "owner@example.test" };

const account = Function.pipe(
  {
    userId: "u-ada",
    name: "Ada Lovelace",
    email: "ada@example.test",
    role: "client",
    emailVerified: false,
    status: "created",
  },
  // oxlint-disable-next-line effecttsgo/schema-sync -- decodes a literal this module writes, once at module load, into a fixture that several story steps embed in Messages and Models built outside any Effect
  Schema.decodeSync(EmployeeAccount),
);

const signedIn = (form: Model.EmployeeForm = Model.initEmployeeForm()): Model.Model => ({
  session: Model.Session.SignedIn({ identity: owner, form }),
});

const filled = UiStruct.evolve(Model.initEmployeeForm(), {
  name: Field.Valid({ value: "Ada Lovelace" }),
  email: Field.Valid({ value: "Ada@Example.test" }),
});

const creating = UiStruct.evolve(filled, { creation: Model.Creation.Creating({ email: "Ada@Example.test" }) });

const loading: Model.Model = { session: Model.Session.Loading() };

const formOf = (next: Model.Model) => (Model.Session.guards.SignedIn(next.session) ? next.session.form : undefined);

const story = Story.make(AppNoDeps, {});

describe("identity", () => {
  it.effect("only a pending check opens the owner's page", () =>
    Effect.gen(function* () {
      const pending = yield* story;

      pending.given(loading).send(Message.Message.SucceededLoadIdentity({ identity: owner }));

      expect(pending.model).toStrictEqual(signedIn());

      const signingOut = yield* story;

      signingOut
        .given({ session: Model.Session.SigningOut() })
        .send(Message.Message.SucceededLoadIdentity({ identity: owner }));

      expect(signingOut.model.session).toStrictEqual(Model.Session.SigningOut());
    }),
  );

  it.effect.each<readonly [Message.IdentityProblem, Model.Session]>([
    [Message.IdentityProblem.SignedOut(), Model.Session.SignedOut({ login: Model.initLogin(), ended: false })],
    [Message.IdentityProblem.Denied(), Model.Session.Denied()],
    [Message.IdentityProblem.Unavailable(), Model.Session.Unavailable()],
  ])("a failed check %j shows %j", ([problem, session]) =>
    Effect.map(story, (s) => {
      s.given(loading).send(Message.Message.FailedLoadIdentity({ problem }));

      expect(s.model.session).toStrictEqual(session);
    }),
  );

  it.effect("retrying an unavailable check asks again", () =>
    Effect.map(story, (s) => {
      s.given({ session: Model.Session.Unavailable() }).send(Message.Message.ClickedRetry());

      expect(s.model.session).toStrictEqual(Model.Session.Loading());

      s.expectExact(Command.LoadIdentity.make()).resolve(
        Command.LoadIdentity,
        Message.Message.SucceededLoadIdentity({ identity: owner }),
      );
    }),
  );
});

describe("login", () => {
  it.effect("an invalid email shows its error and sends nothing", () =>
    Effect.map(story, (s) => {
      s.given({ session: Model.Session.SignedOut({ login: Model.initLogin(), ended: false }) }).send(
        Message.Message.SubmittedLogin(),
      );

      expect(Model.Session.guards.SignedOut(s.model.session) && Field.isInvalid(s.model.session.login.email)).toBe(
        true,
      );

      s.expectNone();
    }),
  );

  it.effect("a valid email asks for one link at a time and reports that it was requested", () =>
    Effect.map(story, (s) => {
      s.given({ session: Model.Session.SignedOut({ login: Model.initLogin(), ended: true }) })
        .send(Message.Message.ChangedLoginEmail({ value: "owner@example.test" }))
        .send(Message.Message.SubmittedLogin())
        .keepPending(Command.SendMagicLink)
        .send(Message.Message.SubmittedLogin())
        .expectExact(Command.SendMagicLink.make({ email: "owner@example.test" }))
        .resolve(Command.SendMagicLink, Message.Message.SucceededSendMagicLink({ email: "owner@example.test" }));

      expect(s.model.session).toMatchObject({
        login: { request: Model.LoginRequest.Sent({ email: "owner@example.test" }) },
      });
    }),
  );
});

describe("employee creation", () => {
  it.effect("an empty form shows both errors and creates nothing", () =>
    Effect.map(story, (s) => {
      s.given(signedIn()).send(Message.Message.SubmittedEmployee());

      const form = formOf(s.model);

      expect(
        Array.map([form?.name, form?.email], (field) => field !== undefined && Field.isInvalid(field)),
      ).toStrictEqual([true, true]);

      s.expectNone();
    }),
  );

  it.effect("a 65-character name is refused before any request", () =>
    Effect.map(story, (s) => {
      s.given(signedIn())
        .send(Message.Message.ChangedEmployeeName({ value: Function.pipe("x", String.repeat(65)) }))
        .send(Message.Message.ChangedEmployeeEmail({ value: "ada@example.test" }))
        .send(Message.Message.SubmittedEmployee());

      const name = formOf(s.model)?.name;

      expect(
        name === undefined
          ? []
          : Field.match(name, {
              onNotValidated: () => [],
              onValidating: () => [],
              onValid: () => [],
              onInvalid: (invalid) => invalid.errors,
            }),
      ).toStrictEqual(["Name must be at most 64 characters"]);

      s.expectNone();
    }),
  );

  it.effect("a second submit while one is in flight sends nothing more, and the result shows the user ID", () =>
    Effect.map(story, (s) => {
      s.given(signedIn(filled))
        .send(Message.Message.SubmittedEmployee())
        .keepPending(Command.CreateEmployee)
        .send(Message.Message.SubmittedEmployee())
        .send(Message.Message.ChangedEmployeeEmail({ value: "other@example.test" }))
        .expectExact(Command.CreateEmployee.make({ name: "Ada Lovelace", email: "Ada@Example.test" }))
        .resolve(
          Command.CreateEmployee,
          Message.Message.SucceededCreateEmployee({ email: "Ada@Example.test", account }),
        );

      expect(formOf(s.model)).toStrictEqual(
        UiStruct.evolve(Model.initEmployeeForm(), { creation: Model.Creation.Created({ account }) }),
      );
    }),
  );

  it.effect("a duplicate keeps the form and shows the existing user ID", () =>
    Effect.map(story, (s) => {
      s.given(signedIn(creating)).send(
        Message.Message.FailedCreateEmployee({
          email: "Ada@Example.test",
          problem: Message.CreationProblem.Duplicate({ userId: "u-existing" }),
        }),
      );

      expect(formOf(s.model)).toStrictEqual(
        UiStruct.evolve(filled, {
          creation: Model.Creation.Duplicate({ email: "Ada@Example.test", userId: "u-existing" }),
        }),
      );
    }),
  );

  it.effect("an uncertain write keeps the name and email, and a retry sends the same email again", () =>
    Effect.map(story, (s) => {
      s.given(signedIn(creating)).send(
        Message.Message.FailedCreateEmployee({
          email: "Ada@Example.test",
          problem: Message.CreationProblem.Uncertain(),
        }),
      );

      expect(formOf(s.model)).toStrictEqual(
        UiStruct.evolve(filled, { creation: Model.Creation.Uncertain({ email: "Ada@Example.test" }) }),
      );

      s.send(Message.Message.SubmittedEmployee())
        .expectExact(Command.CreateEmployee.make({ name: "Ada Lovelace", email: "Ada@Example.test" }))
        .resolve(
          Command.CreateEmployee,
          Message.Message.FailedCreateEmployee({
            email: "Ada@Example.test",
            problem: Message.CreationProblem.Duplicate({ userId: "u-ada" }),
          }),
        );
    }),
  );

  it.effect.each<readonly [Message.CreationProblem, Model.Session]>([
    [Message.CreationProblem.SignedOut(), Model.Session.SignedOut({ login: Model.initLogin(), ended: true })],
    [Message.CreationProblem.Denied(), Model.Session.Denied()],
  ])("a refusal %j removes the owner's page", ([problem, session]) =>
    Effect.map(story, (s) => {
      s.given(signedIn(creating)).send(Message.Message.FailedCreateEmployee({ email: "Ada@Example.test", problem }));

      expect(s.model.session).toStrictEqual(session);
    }),
  );

  it.effect("signing out while a creation is in flight ignores its late reply", () =>
    Effect.map(story, (s) => {
      s.given(signedIn(creating))
        .send(Message.Message.ClickedSignOut())
        .expectExact(Command.SignOut.make())
        .keepPending(Command.SignOut)
        .send(Message.Message.SucceededCreateEmployee({ email: "Ada@Example.test", account }));

      expect(s.model.session).toStrictEqual(Model.Session.SigningOut());

      s.resolve(Command.SignOut, Message.Message.SucceededSignOut());

      expect(s.model.session).toStrictEqual(Model.Session.SignedOut({ login: Model.initLogin(), ended: false }));

      s.send(Message.Message.SucceededLoadIdentity({ identity: owner }));

      expect(Model.Session.guards.SignedIn(s.model.session)).toBe(false);
    }),
  );

  it.effect("an unconfirmed sign-out never shows the owner's page again", () =>
    Effect.map(story, (s) => {
      s.given(signedIn())
        .send(Message.Message.ClickedSignOut())
        .resolve(Command.SignOut, Message.Message.FailedSignOut());

      expect(s.model.session).toStrictEqual(Model.Session.SignOutUnconfirmed());

      s.send(Message.Message.ClickedRetry());

      expect(s.model.session).toStrictEqual(Model.Session.SignOutUnconfirmed());

      s.expectNone();
    }),
  );
});

describe("start", () => {
  it.effect("opens on the session check and asks for the owner's identity", () =>
    Effect.map(story, (s) => {
      expect(s.model).toStrictEqual(loading);

      s.expectExact(Command.LoadIdentity.make()).resolve(
        Command.LoadIdentity,
        Message.Message.SucceededLoadIdentity({ identity: owner }),
      );

      expect(s.model).toStrictEqual(signedIn());
    }),
  );
});
