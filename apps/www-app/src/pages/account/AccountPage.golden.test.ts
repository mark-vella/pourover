/// <reference types="vite/client" />
// Transitional: holds the Effect UI account page to the Foldkit app's recorded markup; the migration's last unit deletes it.
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Record from "effect/Record";
import * as String from "effect/String";
import { describe, expect } from "vitest";

import * as BrowserCase from "@effect/ui/html/testing/BrowserCase";
import * as Router from "@effect/ui/Router";
import * as Case from "@effect/ui/testing/Case";
import { it } from "@effect/vitest";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import { UserId } from "@pourover/onboarding/UserId";

import { redactPassword } from "../../domain/Password.ts";
import { ApplicationRoute, LoggedInRoute } from "../../routes.ts";
import { AuthSession } from "../../service/AuthSession.ts";
import { Onboarding } from "../../service/Onboarding.ts";
import { goldenPage, loggedInPageSlot } from "../../testing/goldenPage.ts";
import { normalizeHtml } from "../../testing/normalizeHtml.ts";
import { AccountPage } from "./AccountPage.ts";
import {
  type AccountPageModel,
  Deletion,
  Identity,
  PasswordChange,
  PasswordChangeProblem,
  PasswordProblem,
  Reauthentication,
  SignInLink,
  initModel,
} from "./model.ts";

const goldenFiles = Record.mapKeys(
  import.meta.glob<string>("../../testing/golden/*.html", { query: "?raw", import: "default", eager: true }),
  (path) => Function.pipe(path, String.replace("../../testing/golden/", ""), String.replace(".html", "")),
);

const email = "sam@example.com";

const userId = UserId.make("u-sam");

const commandId = ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

const atAccount = LoggedInRoute.Account();

const account = (fields: Partial<AccountPageModel>): AccountPageModel => ({
  ...initModel(userId, atAccount),
  identity: Identity.Loaded({ email }),
  ...fields,
});

const reauthenticating = (
  reauthentication: Reauthentication,
  link: SignInLink = SignInLink.NotSent(),
  fields: Partial<AccountPageModel> = {},
): AccountPageModel =>
  account({
    confirmation: email,
    deletion: Deletion.Reauthenticating({ commandId, reauthentication, link }),
    ...fields,
  });

const changing = (passwordChange: PasswordChange): AccountPageModel =>
  account({
    currentPassword: redactPassword("not the password"),
    newPassword: redactPassword("a fresh browser password"),
    passwordChange,
  });

const passwordFailed = (problem: PasswordChangeProblem): AccountPageModel =>
  account({ passwordChange: PasswordChange.Failed({ problem }) });

/** Every account state of `src/golden.test.ts`. */
const states: ReadonlyArray<readonly [name: string, model: AccountPageModel]> = [
  // Identity and deletion
  ["account-loading", initModel(userId, atAccount)],
  ["account-identity-unavailable", account({ identity: Identity.Unavailable() })],
  ["account", account({})],
  ["account-password", account({})],
  ["account-typed", account({ confirmation: email })],
  ["account-confirmed", account({ confirmation: "SAM@EXAMPLE.COM" })],
  ["account-link-expired", account({ deletion: Deletion.LinkExpired() })],
  ["account-deleting", account({ confirmation: email, deletion: Deletion.Deleting() })],
  ["account-deleting-after-sign-in", account({ confirmation: email, deletion: Deletion.DeletingAfterSignIn() })],
  ["account-resending", account({ confirmation: email, deletion: Deletion.Resending() })],
  ["account-refused", account({ confirmation: email, deletion: Deletion.Refused() })],
  ["account-unconfirmed", account({ confirmation: email, deletion: Deletion.Unconfirmed({ commandId }) })],
  ["account-signing-out", account({ confirmation: email, deletion: Deletion.SigningOut() })],
  ["account-sign-out-failed", account({ confirmation: email, deletion: Deletion.SignOutFailed() })],

  // Confirm it's you
  ["account-confirm-you", reauthenticating(Reauthentication.Asked())],
  [
    "account-confirm-you-typed",
    reauthenticating(Reauthentication.Asked(), SignInLink.NotSent(), { password: redactPassword("correct horse") }),
  ],
  ["account-took-too-long", reauthenticating(Reauthentication.TookTooLong())],
  [
    "account-checking-password",
    reauthenticating(Reauthentication.CheckingPassword(), SignInLink.NotSent(), {
      password: redactPassword("correct horse"),
    }),
  ],
  ["account-wrong-password", reauthenticating(Reauthentication.RefusedPassword({ problem: PasswordProblem.Wrong() }))],
  [
    "account-password-unverified",
    reauthenticating(Reauthentication.RefusedPassword({ problem: PasswordProblem.Unverified() })),
  ],
  [
    "account-password-unchecked",
    reauthenticating(Reauthentication.RefusedPassword({ problem: PasswordProblem.Unchecked() })),
  ],
  ["account-sending-link", reauthenticating(Reauthentication.SendingLink())],
  ["account-confirm-you-link-sent", reauthenticating(Reauthentication.SentLink(), SignInLink.CoolingDown())],
  ["account-link-resendable", reauthenticating(Reauthentication.SentLink(), SignInLink.Resendable())],
  ["account-link-not-sent", reauthenticating(Reauthentication.LinkNotSent())],

  // Password change
  ["account-password-typed", changing(PasswordChange.Idle())],
  ["account-password-changing", changing(PasswordChange.Changing())],
  ["account-password-changed", account({ passwordChange: PasswordChange.Changed() })],
  ["account-password-wrong", passwordFailed(PasswordChangeProblem.Wrong())],
  ["account-password-none", passwordFailed(PasswordChangeProblem.NoPassword())],
  ["account-password-rejected", passwordFailed(PasswordChangeProblem.Rejected())],
  ["account-password-too-many", passwordFailed(PasswordChangeProblem.TooManyRequests())],
  ["account-password-signed-out", passwordFailed(PasswordChangeProblem.SignedOut())],
  ["account-password-unavailable", passwordFailed(PasswordChangeProblem.Unavailable())],
];

// A state starts from its Model, so no Command runs and nothing reaches either service.
const noServices = Layer.merge(Layer.mock(AuthSession, {}), Layer.mock(Onboarding, {}));

const pageRoot = Effect.acquireRelease(
  Effect.sync(() => {
    const container = document.createElement("div");
    document.body.append(container);

    return container;
  }),
  (container) => Effect.sync(() => container.remove()),
);

/** Mounts the page at `model`, with the Router at `/account`, and prints the normalized markup of the page's root. */
const renderedPage = Effect.fnUntraced(function* (model: AccountPageModel) {
  const container = yield* pageRoot;

  const router = Router.memory({ routes: ApplicationRoute, url: ApplicationRoute.print(atAccount) });

  const { golden } = Case.make(AccountPage, {
    golden: { props: { userId, initialRoute: atAccount }, model, layer: Layer.merge(noServices, router) },
  });

  yield* BrowserCase.mount(golden, container);

  const page = yield* Effect.fromNullishOr(container.firstElementChild);

  return normalizeHtml(page);
}, Effect.scoped);

describe("golden markup of the account page", () => {
  it.effect.each(states)("%s renders the page the Foldkit app recorded", ([name, model]) =>
    Effect.gen(function* () {
      const file = yield* Effect.fromNullishOr(goldenFiles[name]);
      const recorded = yield* goldenPage(file, loggedInPageSlot);
      const rendered = yield* renderedPage(model);

      expect(rendered).toBe(recorded);
    }),
  );
});
