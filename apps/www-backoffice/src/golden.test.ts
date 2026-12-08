/// <reference types="vite/client" />
// Transitional: holds the Effect UI app's markup to the Foldkit views' recorded markup; the migration's last unit deletes it.
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { describe, expect } from "vitest";

import * as BrowserCase from "@effect/ui/html/testing/BrowserCase";
import * as Case from "@effect/ui/testing/Case";
import * as UiStruct from "@effect/ui/UiStruct";
import { it } from "@effect/vitest";

import { EmployeeAccount } from "@pourover/auth/BackofficeRpcs";
import { Invalid, Valid } from "@pourover/ui-www/Field";

import { App } from "./App.ts";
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
import { normalizeDocument } from "./testing/normalizeHtml.ts";

const owner = { userId: "u-owner", email: "owner@example.test" };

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

const plainStates: ReadonlyArray<readonly [name: string, model: Model]> = [
  ["loading", { session: Session.Loading() }],
  ["signed-out", signedOut()],
  ["signed-out-ended", signedOut(initLogin(), true)],
  [
    "signed-out-invalid-email",
    signedOut(
      UiStruct.evolve(initLogin(), {
        email: Invalid({ value: "owner", errors: ["Enter a valid email address"] }),
      }),
    ),
  ],
  ["signed-out-sending", signedOut(UiStruct.evolve(typedLogin, { request: LoginRequest.Sending() }))],
  [
    "signed-out-sent",
    signedOut(UiStruct.evolve(typedLogin, { request: LoginRequest.Sent({ email: "owner@example.test" }) })),
  ],
  ["signed-out-refused", signedOut(UiStruct.evolve(typedLogin, { request: LoginRequest.Refused() }))],
  ["signed-out-unavailable", signedOut(UiStruct.evolve(typedLogin, { request: LoginRequest.Unavailable() }))],
  ["denied", { session: Session.Denied() }],
  ["unavailable", { session: Session.Unavailable() }],
  ["signing-out", { session: Session.SigningOut() }],
  ["sign-out-unconfirmed", { session: Session.SignOutUnconfirmed() }],
  ["signed-in", signedIn()],
  [
    "signed-in-invalid",
    signedIn(
      UiStruct.evolve(initEmployeeForm(), {
        name: Invalid({ value: " ", errors: ["Name is required"] }),
        email: Invalid({ value: "ada", errors: ["Enter a valid email address"] }),
      }),
    ),
  ],
  ["signed-in-filled", signedIn(filled)],
  ["signed-in-creating", withCreation(Creation.Creating({ email: "Ada@Example.test" }))],
  ["signed-in-duplicate", withCreation(Creation.Duplicate({ email: "Ada@Example.test", userId: "u-ada" }))],
  ["signed-in-rejected", withCreation(Creation.Rejected())],
  ["signed-in-uncertain", withCreation(Creation.Uncertain({ email: "Ada@Example.test" }))],
];

const created = Schema.decodeEffect(EmployeeAccount)({
  userId: "u-ada",
  name: "Ada Lovelace",
  email: "ada@example.test",
  role: "client",
  emailVerified: false,
  status: "created",
}).pipe(Effect.map((account) => withCreation(Creation.Created({ account }))));

/** Every state the view distinguishes: each `Session` case, each `LoginRequest` and `Creation` case and each field state. */
const states: ReadonlyArray<readonly [name: string, model: Effect.Effect<Model, Schema.SchemaError>]> = Array.append(
  Array.map(plainStates, ([name, model]) => [name, Effect.succeed(model)] as const),
  ["signed-in-created", created],
);

// A state starts from its Model, so no Command runs and nothing reaches the session.
const noSession = Layer.mock(BackofficeSession, {});

const appRoot = Effect.acquireRelease(
  Effect.sync(() => {
    const container = document.createElement("div");
    document.body.append(container);

    return container;
  }),
  (container) => Effect.sync(() => container.remove()),
);

/** Mounts the app at `model` in this document and prints the document's title and the normalized markup of the app root. */
const renderedMarkup = Effect.fnUntraced(function* (state: Effect.Effect<Model, Schema.SchemaError>) {
  const model = yield* state;
  const container = yield* appRoot;
  const { golden } = Case.make(App, { golden: { model, layer: noSession } });

  yield* BrowserCase.mount(golden, container);

  const body = yield* Effect.fromNullishOr(container.firstElementChild);

  return normalizeDocument(document.title, body);
}, Effect.scoped);

describe("golden markup", () => {
  it.effect.each(states)("%s renders its recorded markup", ([name, model]) =>
    Effect.gen(function* () {
      const markup = yield* renderedMarkup(model);

      yield* Effect.promise(() => expect(markup).toMatchFileSnapshot(`./testing/golden/${name}.html`));
    }),
  );

  it("records no file for a state it no longer renders", () => {
    const recorded = Array.sort(Record.keys(import.meta.glob("./testing/golden/*.html")), Order.String);

    const rendered = Array.sort(
      Array.map(states, ([name]) => `./testing/golden/${name}.html`),
      Order.String,
    );

    expect(recorded).toEqual(rendered);
  });
});
