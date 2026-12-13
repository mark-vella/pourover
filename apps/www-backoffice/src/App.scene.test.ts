import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { describe, expect } from "vitest";

import * as HtmlLocator from "@effect/ui/html/testing/HtmlLocator";
import * as HtmlPlay from "@effect/ui/html/testing/HtmlPlay";
import * as HtmlScene from "@effect/ui/html/testing/HtmlScene";
import * as Locator from "@effect/ui/testing/Locator";
import * as TestHost from "@effect/ui/testing/TestHost";
import * as UiStruct from "@effect/ui/UiStruct";
import { it } from "@effect/vitest";

import { BackofficeUnauthorized, EmployeeAccount } from "@pourover/auth/BackofficeRpcs";
import { Valid } from "@pourover/ui-www/Field";

import { App, AppNoDeps } from "./App.ts";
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
import { BackofficeSession } from "./service/BackofficeSession.ts";
import { title } from "./view.ts";

const { label, role } = HtmlLocator;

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

  it.effect("the mounted app's head carries the title of the session it shows", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(App, {});

      yield* play.expect(role("heading", { name: "Sign in" })).toExist();

      expect(play.root.head().title).toBe("Sign in \u00b7 Backoffice");
    }).pipe((effect) =>
      Effect.flatMap(
        Layer.build(
          Layer.mock(BackofficeSession, { identity: Effect.fail(BackofficeUnauthorized.make({})) }).pipe(
            Layer.provideMerge(TestHost.layer()),
          ),
        ),
        (context) => Effect.provideContext(effect, context),
      ),
    ),
  );
});

/** The field `labelText` names is invalid: it carries `aria-invalid` and points at its description, which says `message`. */
const showsFieldError =
  (labelText: string, id: string, message: string) =>
  <S extends HtmlScene.Steps.Any>(s: S): S =>
    s
      .expect(label(labelText))
      .toHaveAttributes({ "aria-invalid": "true", "aria-describedby": `${id}-description` })
      .expect(Locator.attr("id", `${id}-description`))
      .toHaveText(message);

const showsNoFieldError =
  (labelText: string, id: string) =>
  <S extends HtmlScene.Steps.Any>(s: S): S =>
    s
      .expect(label(labelText))
      .toHaveAttributes({ "aria-invalid": false, "aria-describedby": false })
      .expect(Locator.attr("id", `${id}-description`))
      .toBeAbsent();

describe("field errors", () => {
  it.effect("an empty sign-in submit says the email is required", () =>
    Effect.gen(function* () {
      const s = yield* scene;

      s.given(signedOut())
        .submit(role("form"))
        .pipe(showsFieldError("Email", "login-email", "Email is required"));
    }),
  );

  it.effect("a sign-in email without a domain is described as invalid until it is valid", () =>
    Effect.gen(function* () {
      const s = yield* scene;

      s.given(signedOut())
        .type(label("Email"), "owner@")
        .pipe(showsFieldError("Email", "login-email", "Enter a valid email address"))
        .type(label("Email"), "owner@example.test")
        .pipe(showsNoFieldError("Email", "login-email"));
    }),
  );

  it.effect("an empty employee submit says both fields are required", () =>
    Effect.gen(function* () {
      const s = yield* scene;

      s.given(signedIn())
        .submit(role("form"))
        .pipe(
          showsFieldError("Name", "employee-name", "Name is required"),
          showsFieldError("Email", "employee-email", "Email is required"),
        );
    }),
  );

  it.effect("a 65-character employee name and an email without a domain are described, then clear when valid", () =>
    Effect.gen(function* () {
      const s = yield* scene;

      s.given(signedIn())
        .type(label("Name"), String.repeat(65)("a"))
        .type(label("Email"), "ada")
        .pipe(
          showsFieldError("Name", "employee-name", "Name must be at most 64 characters"),
          showsFieldError("Email", "employee-email", "Enter a valid email address"),
        )
        .type(label("Name"), "Ada Lovelace")
        .type(label("Email"), "ada@example.test")
        .pipe(showsNoFieldError("Name", "employee-name"), showsNoFieldError("Email", "employee-email"));
    }),
  );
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
        .toExist()
        .expect(holding(Locator.attr("aria-live", "polite"), "No email was sent to this address."))
        .toExist();
    }),
  );

  it.effect("a refused creation is announced from the polite live region", () =>
    Effect.gen(function* () {
      const s = yield* scene;

      s.given(withCreation(Creation.Rejected()))
        .expect(Locator.attr("aria-live", "polite"))
        .toHaveText("The account could not be created. Check the name and email.");
    }),
  );
});

describe("autocomplete", () => {
  it.effect.each([
    { name: "the sign-in email", model: signedOut(), autocomplete: "email" },
    { name: "a new employee's email", model: signedIn(), autocomplete: "off" },
  ] as const)("$name is autocomplete=$autocomplete", ({ model, autocomplete }) =>
    Effect.gen(function* () {
      const s = yield* scene;

      s.given(model).expect(label("Email")).toHaveAttributes({ type: "email", autocomplete });
    }),
  );
});

describe("busy buttons", () => {
  it.effect.each([
    { name: "idle sign-in", model: signedOut(typedLogin), button: "Email me a sign-in link", busy: "false" },
    {
      name: "sending a link",
      model: signedOut(UiStruct.evolve(typedLogin, { request: LoginRequest.Sending() })),
      button: "Sending link\u2026",
      busy: "true",
    },
    { name: "idle creation", model: signedIn(filled), button: "Create account", busy: "false" },
    {
      name: "creating",
      model: withCreation(Creation.Creating({ email: "Ada@Example.test" })),
      button: "Creating account\u2026",
      busy: "true",
    },
  ] as const)("$name marks $button aria-busy=$busy", ({ model, button, busy }) =>
    Effect.gen(function* () {
      const s = yield* scene;

      s.given(model)
        .expect(role("button", { name: button }))
        .toHaveAttribute("aria-busy", busy);
    }),
  );
});
