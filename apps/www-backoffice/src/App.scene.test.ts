import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { describe, expect } from "vitest";

import * as HtmlLocator from "@effect/ui/html/testing/HtmlLocator";
import * as HtmlScene from "@effect/ui/html/testing/HtmlScene";
import * as Locator from "@effect/ui/testing/Locator";
import * as UiStruct from "@effect/ui/UiStruct";
import { it } from "@effect/vitest";

import { EmployeeAccount } from "@pourover/auth/BackofficeRpcs";
import { Valid } from "@pourover/ui-www/Field";

import { AppNoDeps } from "./App.ts";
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
import { title } from "./view.ts";

const { role } = HtmlLocator;

const scene = HtmlScene.make(AppNoDeps, {});

const owner = { userId: "u-owner", email: "owner@example.test" };

/** The elements `container` finds whose text holds `text`. */
const holding = (container: Locator.Locator, text: string) =>
  Locator.make(`${container.description} holding ${text}`, (root) =>
    Array.filter(container.all(root), (node) => String.includes(text)(Locator.textOf(node))),
  );

const signedOut = (login: Login = initLogin(), ended = false): Model => ({
  session: Session.SignedOut({ login, ended }),
});

const typedLogin = UiStruct.evolve(initLogin(), { email: Valid({ value: "owner@example.test" }) });

const signedIn = (form: EmployeeForm = initEmployeeForm()): Model => ({
  session: Session.SignedIn({ identity: owner, form }),
});

const filled = UiStruct.evolve(initEmployeeForm(), {
  name: Valid({ value: "Ada Lovelace" }),
  email: Valid({ value: "Ada@Example.test" }),
});

const withCreation = (creation: Creation): Model => signedIn(UiStruct.evolve(filled, { creation }));

describe("document title", () => {
  it.each([
    [Session.Loading(), "Backoffice"],
    [Session.SignedOut({ login: initLogin(), ended: false }), "Sign in \u00b7 Backoffice"],
    [Session.SignedOut({ login: initLogin(), ended: true }), "Sign in \u00b7 Backoffice"],
    [Session.Denied(), "No access \u00b7 Backoffice"],
    [Session.Unavailable(), "Unavailable \u00b7 Backoffice"],
    [Session.SigningOut(), "Signing out \u00b7 Backoffice"],
    [Session.SignOutUnconfirmed(), "Sign-out not confirmed \u00b7 Backoffice"],
    [Session.SignedIn({ identity: owner, form: initEmployeeForm() }), "Employee accounts \u00b7 Backoffice"],
  ])("%j is titled %s", (session, expected) => {
    expect(title(session)).toBe(expected);
  });
});

describe("notices and problems", () => {
  it.effect.each([
    { name: "loading", model: { session: Session.Loading() }, role: "status", text: "Checking your session\u2026" },
    {
      name: "session ended",
      model: signedOut(initLogin(), true),
      role: "status",
      text: "Your session ended. Sign in again to continue.",
    },
    {
      name: "link sent",
      model: signedOut(UiStruct.evolve(typedLogin, { request: LoginRequest.Sent({ email: "owner@example.test" }) })),
      role: "status",
      text: "We asked for a sign-in link for owner@example.test.",
    },
    {
      name: "link refused",
      model: signedOut(UiStruct.evolve(typedLogin, { request: LoginRequest.Refused() })),
      role: "alert",
      text: "This browser is not allowed to sign in to the backoffice.",
    },
    {
      name: "sign-in unavailable",
      model: signedOut(UiStruct.evolve(typedLogin, { request: LoginRequest.Unavailable() })),
      role: "alert",
      text: "Sign-in is unavailable right now. Try again in a moment.",
    },
    {
      name: "denied",
      model: { session: Session.Denied() },
      role: "alert",
      text: "This account cannot use the backoffice. Sign out and sign in with the owner's account.",
    },
    {
      name: "session unavailable",
      model: { session: Session.Unavailable() },
      role: "alert",
      text: "We could not check your session. Try again in a moment.",
    },
    { name: "signing out", model: { session: Session.SigningOut() }, role: "status", text: "Signing out\u2026" },
    {
      name: "sign-out unconfirmed",
      model: { session: Session.SignOutUnconfirmed() },
      role: "alert",
      text: "We could not confirm that you signed out. Try again before you leave this browser.",
    },
    {
      name: "duplicate",
      model: withCreation(Creation.Duplicate({ email: "Ada@Example.test", userId: "u-ada" })),
      role: "status",
      text: "An account already uses ada@example.test",
    },
    {
      name: "rejected",
      model: withCreation(Creation.Rejected()),
      role: "alert",
      text: "The account could not be created. Check the name and email.",
    },
    {
      name: "uncertain",
      model: withCreation(Creation.Uncertain({ email: "Ada@Example.test" })),
      role: "alert",
      text: "We could not confirm whether the account for ada@example.test was created.",
    },
  ] as const)("$name shows its $role", ({ model, role: shownRole, text }) =>
    Effect.gen(function* () {
      const s = yield* scene;

      s.given(model)
        .expect(holding(role(shownRole), text))
        .toExist();
    }),
  );

  it.effect("a created account shows its status", () =>
    Effect.gen(function* () {
      const account = yield* Schema.decodeEffect(EmployeeAccount)({
        userId: "u-ada",
        name: "Ada Lovelace",
        email: "ada@example.test",
        role: "client",
        emailVerified: false,
        status: "created",
      });

      const s = yield* scene;

      s.given(withCreation(Creation.Created({ account })))
        .expect(holding(role("status"), "No email was sent to this address."))
        .toExist();
    }),
  );
});
