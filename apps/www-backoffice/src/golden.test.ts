/// <reference types="vite/client" />
// Transitional: records the Foldkit views' markup so the Effect UI port can be compared with it; the migration's last unit deletes it.
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { Invalid, Valid } from "foldkit/fieldValidation";
import { given, scene, tap } from "foldkit/scene";
import { modifyFields } from "foldkit/struct";
import { describe, expect } from "vitest";

import { it } from "@effect/vitest";

import { EmployeeAccount } from "@pourover/auth/BackofficeRpcs";

// Foldkit's own DOM renderer, which `foldkit` does not export: the patch its runtime runs on every render.
import { patch } from "../node_modules/foldkit/dist/vdom.js";
import { ApplicationBlock, layer } from "./index.ts";
import { initEmployeeForm, initLogin } from "./init.ts";
import { Creation, type EmployeeForm, type Login, LoginRequest, type Model, Session } from "./model.ts";
import { normalizeDocument } from "./testing/normalizeHtml.ts";
import { title } from "./view.ts";

const subject = { block: ApplicationBlock, layer };

const owner = { userId: "u-owner", email: "owner@example.test" };

const signedOut = (login: Login = initLogin(), ended = false): Model => ({
  session: Session.SignedOut({ login, ended }),
});

const typedLogin = modifyFields(initLogin(), { email: () => Valid({ value: "owner@example.test" }) });

const signedIn = (form: EmployeeForm = initEmployeeForm()): Model => ({
  session: Session.SignedIn({ identity: owner, form }),
});

const filled = modifyFields(initEmployeeForm(), {
  name: () => Valid({ value: "Ada Lovelace" }),
  email: () => Valid({ value: "Ada@Example.test" }),
});

const withCreation = (creation: Creation): Model => signedIn(modifyFields(filled, { creation: () => creation }));

const plainStates: ReadonlyArray<readonly [name: string, model: Model]> = [
  ["loading", { session: Session.Loading() }],
  ["signed-out", signedOut()],
  ["signed-out-ended", signedOut(initLogin(), true)],
  [
    "signed-out-invalid-email",
    signedOut(
      modifyFields(initLogin(), {
        email: () => Invalid({ value: "owner", errors: ["Enter a valid email address"] }),
      }),
    ),
  ],
  ["signed-out-sending", signedOut(modifyFields(typedLogin, { request: () => LoginRequest.Sending() }))],
  [
    "signed-out-sent",
    signedOut(modifyFields(typedLogin, { request: () => LoginRequest.Sent({ email: "owner@example.test" }) })),
  ],
  ["signed-out-refused", signedOut(modifyFields(typedLogin, { request: () => LoginRequest.Refused() }))],
  ["signed-out-unavailable", signedOut(modifyFields(typedLogin, { request: () => LoginRequest.Unavailable() }))],
  ["denied", { session: Session.Denied() }],
  ["unavailable", { session: Session.Unavailable() }],
  ["signing-out", { session: Session.SigningOut() }],
  ["sign-out-unconfirmed", { session: Session.SignOutUnconfirmed() }],
  ["signed-in", signedIn()],
  [
    "signed-in-invalid",
    signedIn(
      modifyFields(initEmployeeForm(), {
        name: () => Invalid({ value: " ", errors: ["Name is required"] }),
        email: () => Invalid({ value: "ada", errors: ["Enter a valid email address"] }),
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

const appRoot = Effect.acquireRelease(
  Effect.sync(() => {
    const container = document.createElement("div");
    document.body.append(container);

    return container;
  }),
  (container) => Effect.sync(() => container.remove()),
);

/** Renders the view of `model` through Foldkit's DOM renderer and prints its title and the normalized markup of the app root. */
const renderedMarkup = Effect.fnUntraced(function* (state: Effect.Effect<Model, Schema.SchemaError>) {
  const model = yield* state;
  const container = yield* appRoot;
  let markup = Option.none<string>();

  yield* scene(
    subject,
    given(model),
    tap(({ html }) => {
      const placeholder = document.createElement("div");
      container.append(placeholder);
      patch(placeholder, html);
      markup = Option.fromNullishOr(container.firstElementChild).pipe(
        Option.map((body) => normalizeDocument(title(model.session), body)),
      );
    }),
  );

  return yield* Effect.fromOption(markup);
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
