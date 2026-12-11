import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as HtmlLocator from "effect/ui/html/testing/HtmlLocator";
import * as HtmlPlay from "effect/ui/html/testing/HtmlPlay";
import * as HtmlScene from "effect/ui/html/testing/HtmlScene";
import * as Locator from "effect/ui/testing/Locator";
import * as TestHost from "effect/ui/testing/TestHost";
import * as UiStruct from "effect/ui/UiStruct";
import { describe, expect } from "vitest";

import { it } from "@effect/vitest";

import { BackofficeUnauthorized, EmployeeAccount } from "@pourover/auth/BackofficeRpcs";
import * as Field from "@pourover/ui-www/Field";

import { App, AppNoDeps } from "./App.ts";
import * as Model from "./model.ts";
import { BackofficeSession } from "./service/BackofficeSession.ts";
import { title } from "./view.ts";

const { label, role } = HtmlLocator;

const scene = HtmlScene.make(AppNoDeps, {});

const owner = { userId: "u-owner", email: "owner@example.test" };

const holding = (container: Locator.Locator, text: string) =>
  Locator.make(`${container.description} holding ${text}`, (root) =>
    Array.filter(container.all(root), (node) => Function.pipe(Locator.textOf(node), String.includes(text))),
  );

const signedOut = (
  options: { readonly login?: Model.Login | undefined; readonly ended?: boolean | undefined } = {},
): Model.Model => ({
  session: Model.Session.SignedOut({ login: options.login ?? Model.initLogin(), ended: options.ended ?? false }),
});

const typedLogin = UiStruct.evolve(Model.initLogin(), { email: Field.Valid({ value: "owner@example.test" }) });

const signedIn = (form: Model.EmployeeForm = Model.initEmployeeForm()): Model.Model => ({
  session: Model.Session.SignedIn({ identity: owner, form }),
});

const filled = UiStruct.evolve(Model.initEmployeeForm(), {
  name: Field.Valid({ value: "Ada Lovelace" }),
  email: Field.Valid({ value: "Ada@Example.test" }),
});

const withCreation = (creation: Model.Creation): Model.Model => signedIn(UiStruct.evolve(filled, { creation }));

describe("document title", () => {
  it.each([
    [Model.Session.Loading(), "Backoffice"],
    [Model.Session.SignedOut({ login: Model.initLogin(), ended: false }), "Sign in \u00b7 Backoffice"],
    [Model.Session.SignedOut({ login: Model.initLogin(), ended: true }), "Sign in \u00b7 Backoffice"],
    [Model.Session.Denied(), "No access \u00b7 Backoffice"],
    [Model.Session.Unavailable(), "Unavailable \u00b7 Backoffice"],
    [Model.Session.SigningOut(), "Signing out \u00b7 Backoffice"],
    [Model.Session.SignOutUnconfirmed(), "Sign-out not confirmed \u00b7 Backoffice"],
    [
      Model.Session.SignedIn({ identity: owner, form: Model.initEmployeeForm() }),
      "Employee accounts \u00b7 Backoffice",
    ],
  ])("%j is titled %s", (session, expected) => {
    expect(title(session)).toBe(expected);
  });

  it.effect("the mounted app's head carries the title of the session it shows", () => {
    const test = Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, {});

      yield* play.expect(role("heading", { name: "Sign in" })).toExist();

      expect(play.root.head().title).toBe("Sign in \u00b7 Backoffice");
    });

    return Layer.mock(BackofficeSession, { identity: BackofficeUnauthorized.make({}) }).pipe(
      Layer.provideMerge(TestHost.layer()),
      Layer.build,
      Effect.flatMap((context) => Effect.provideContext(test, context)),
    );
  });
});

const showsFieldError =
  (expected: { readonly label: string; readonly id: string; readonly message: string }) =>
  <S extends HtmlScene.Steps.Any>(s: S): S =>
    s
      .expect(label(expected.label))
      .toHaveAttributes({ "aria-invalid": "true", "aria-describedby": `${expected.id}-description` })
      .expect(Locator.attr("id", `${expected.id}-description`))
      .toHaveText(expected.message);

const showsNoFieldError =
  (expected: { readonly label: string; readonly id: string }) =>
  <S extends HtmlScene.Steps.Any>(s: S): S =>
    s
      .expect(label(expected.label))
      .toHaveAttributes({ "aria-invalid": false, "aria-describedby": false })
      .expect(Locator.attr("id", `${expected.id}-description`))
      .toBeAbsent();

describe("field errors", () => {
  it.effect("an empty sign-in submit says the email is required", () =>
    Effect.map(scene, (s) => {
      s.given(signedOut())
        .submit(role("form"))
        .pipe(showsFieldError({ label: "Email", id: "login-email", message: "Email is required" }));
    }),
  );

  it.effect("a sign-in email without a domain is described as invalid until it is valid", () =>
    Effect.map(scene, (s) => {
      s.given(signedOut())
        .type(label("Email"), "owner@")
        .pipe(showsFieldError({ label: "Email", id: "login-email", message: "Enter a valid email address" }))
        .type(label("Email"), "owner@example.test")
        .pipe(showsNoFieldError({ label: "Email", id: "login-email" }));
    }),
  );

  it.effect("an empty employee submit says both fields are required", () =>
    Effect.map(scene, (s) => {
      s.given(signedIn())
        .submit(role("form"))
        .pipe(
          showsFieldError({ label: "Name", id: "employee-name", message: "Name is required" }),
          showsFieldError({ label: "Email", id: "employee-email", message: "Email is required" }),
        );
    }),
  );

  it.effect("a 65-character employee name and an email without a domain are described, then clear when valid", () =>
    Effect.map(scene, (s) => {
      s.given(signedIn())
        .type(label("Name"), Function.pipe("a", String.repeat(65)))
        .type(label("Email"), "ada")
        .pipe(
          showsFieldError({ label: "Name", id: "employee-name", message: "Name must be at most 64 characters" }),
          showsFieldError({ label: "Email", id: "employee-email", message: "Enter a valid email address" }),
        )
        .type(label("Name"), "Ada Lovelace")
        .type(label("Email"), "ada@example.test")
        .pipe(
          showsNoFieldError({ label: "Name", id: "employee-name" }),
          showsNoFieldError({ label: "Email", id: "employee-email" }),
        );
    }),
  );
});

describe("notices and problems", () => {
  it.effect.each([
    {
      name: "loading",
      model: { session: Model.Session.Loading() },
      role: "status",
      text: "Checking your session\u2026",
    },
    {
      name: "session ended",
      model: signedOut({ ended: true }),
      role: "status",
      text: "Your session ended. Sign in again to continue.",
    },
    {
      name: "link sent",
      model: signedOut({
        login: UiStruct.evolve(typedLogin, { request: Model.LoginRequest.Sent({ email: "owner@example.test" }) }),
      }),
      role: "status",
      text: "We asked for a sign-in link for owner@example.test.",
    },
    {
      name: "link refused",
      model: signedOut({ login: UiStruct.evolve(typedLogin, { request: Model.LoginRequest.Refused() }) }),
      role: "alert",
      text: "This browser is not allowed to sign in to the backoffice.",
    },
    {
      name: "sign-in unavailable",
      model: signedOut({ login: UiStruct.evolve(typedLogin, { request: Model.LoginRequest.Unavailable() }) }),
      role: "alert",
      text: "Sign-in is unavailable right now. Try again in a moment.",
    },
    {
      name: "denied",
      model: { session: Model.Session.Denied() },
      role: "alert",
      text: "This account cannot use the backoffice. Sign out and sign in with the owner's account.",
    },
    {
      name: "session unavailable",
      model: { session: Model.Session.Unavailable() },
      role: "alert",
      text: "We could not check your session. Try again in a moment.",
    },
    { name: "signing out", model: { session: Model.Session.SigningOut() }, role: "status", text: "Signing out\u2026" },
    {
      name: "sign-out unconfirmed",
      model: { session: Model.Session.SignOutUnconfirmed() },
      role: "alert",
      text: "We could not confirm that you signed out. Try again before you leave this browser.",
    },
    {
      name: "duplicate",
      model: withCreation(Model.Creation.Duplicate({ email: "Ada@Example.test", userId: "u-ada" })),
      role: "status",
      text: "An account already uses ada@example.test",
    },
    {
      name: "rejected",
      model: withCreation(Model.Creation.Rejected()),
      role: "alert",
      text: "The account could not be created. Check the name and email.",
    },
    {
      name: "uncertain",
      model: withCreation(Model.Creation.Uncertain({ email: "Ada@Example.test" })),
      role: "alert",
      text: "We could not confirm whether the account for ada@example.test was created.",
    },
  ] as const)("$name shows its $role", (testCase) =>
    Effect.map(scene, (s) => {
      s.given(testCase.model)
        .expect(holding(role(testCase.role), testCase.text))
        .toExist();
    }),
  );

  it.effect("a created account shows its status", () =>
    Effect.gen(function* () {
      const account = yield* Function.pipe(
        {
          userId: "u-ada",
          name: "Ada Lovelace",
          email: "ada@example.test",
          role: "client",
          emailVerified: false,
          status: "created",
        },
        Schema.decodeEffect(EmployeeAccount),
      );

      const s = yield* scene;

      s.given(withCreation(Model.Creation.Created({ account })))
        .expect(holding(role("status"), "No email was sent to this address."))
        .toExist()
        .expect(holding(Locator.attr("aria-live", "polite"), "No email was sent to this address."))
        .toExist();
    }),
  );

  it.effect("a refused creation is announced from the polite live region", () =>
    Effect.map(scene, (s) => {
      s.given(withCreation(Model.Creation.Rejected()))
        .expect(Locator.attr("aria-live", "polite"))
        .toHaveText("The account could not be created. Check the name and email.");
    }),
  );
});

describe("autocomplete", () => {
  it.effect.each([
    { name: "the sign-in email", model: signedOut(), autocomplete: "email" },
    { name: "a new employee's email", model: signedIn(), autocomplete: "off" },
  ] as const)("$name is autocomplete=$autocomplete", (testCase) =>
    Effect.map(scene, (s) => {
      s.given(testCase.model)
        .expect(label("Email"))
        .toHaveAttributes({ type: "email", autocomplete: testCase.autocomplete });
    }),
  );
});

describe("busy buttons", () => {
  it.effect.each([
    { name: "idle sign-in", model: signedOut({ login: typedLogin }), button: "Email me a sign-in link", busy: "false" },
    {
      name: "sending a link",
      model: signedOut({ login: UiStruct.evolve(typedLogin, { request: Model.LoginRequest.Sending() }) }),
      button: "Sending link\u2026",
      busy: "true",
    },
    { name: "idle creation", model: signedIn(filled), button: "Create account", busy: "false" },
    {
      name: "creating",
      model: withCreation(Model.Creation.Creating({ email: "Ada@Example.test" })),
      button: "Creating account\u2026",
      busy: "true",
    },
  ] as const)("$name marks $button aria-busy=$busy", (testCase) =>
    Effect.map(scene, (s) => {
      s.given(testCase.model)
        .expect(role("button", { name: testCase.button }))
        .toHaveAttribute("aria-busy", testCase.busy);
    }),
  );
});
