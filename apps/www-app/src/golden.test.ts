/// <reference types="vite/client" />
// Transitional: records the Foldkit views' markup so the Effect UI port can be compared with it; the migration's last unit deletes it.
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import { Invalid, NotValidated, Valid, Validating } from "foldkit/fieldValidation";
import { given, scene, tap } from "foldkit/scene";
import { describe, expect } from "vitest";

import { it } from "@effect/vitest";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import type { Progress } from "@pourover/onboarding/Progress";
import { UserId } from "@pourover/onboarding/UserId";

// Foldkit's own DOM renderer, which `foldkit` does not export: the patch its runtime runs on every render.
import { patch } from "../node_modules/foldkit/dist/vdom.js";
import { initModel as initAccountModel } from "./blocks/loggedIn/blocks/account/init.ts";
import {
  type Model as AccountModel,
  Deletion,
  Identity,
  PasswordChange,
  PasswordChangeProblem,
  PasswordProblem,
  Reauthentication,
  SignInLink,
} from "./blocks/loggedIn/blocks/account/model.ts";
import { initModel as initOnboardingModel } from "./blocks/loggedIn/blocks/onboarding/init.ts";
import {
  Action,
  Intent,
  type Model as OnboardingModel,
  Problem,
  ReminderStop,
  Workflow,
} from "./blocks/loggedIn/blocks/onboarding/model.ts";
import { applyProgress } from "./blocks/loggedIn/blocks/onboarding/update.ts";
import { Model as LoggedInModel, Logout } from "./blocks/loggedIn/model.ts";
import { initModel as initLoginModel } from "./blocks/loggedOut/blocks/login/init.ts";
import { AuthProblem, type Model as LoginModel, Mode, Submission } from "./blocks/loggedOut/blocks/login/model.ts";
import { Model as LoggedOutModel, Notice } from "./blocks/loggedOut/model.ts";
import { redactPassword } from "./domain/Password.ts";
import { redactResetToken } from "./domain/ResetToken.ts";
import { ApplicationBlock, layer } from "./index.ts";
import type { Model } from "./model.ts";
import { ApplicationRoute, type LoggedInRoute, type LoggedOutRoute } from "./route.ts";
import { normalizeDocument } from "./testing/normalizeHtml.ts";
import { title } from "./view.ts";

type ApplicationModel = typeof Model.Type;

const subject = { block: ApplicationBlock, layer };

const sam = { userId: "u-sam", role: "client", status: "created" } as const;

const userId = UserId.make("u-sam");

const email = "sam@example.com";

const commandId = ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

// Logged out

const loggedOut = (
  route: typeof LoggedOutRoute.Type,
  loginModel: LoginModel = initLoginModel(),
  maybeNotice: Option.Option<Notice> = Option.none(),
): ApplicationModel => LoggedOutModel({ route, maybeNotice, loginModel });

const atLogin = (loginModel: LoginModel): ApplicationModel =>
  loggedOut(ApplicationRoute.Login({ stopReminders: false }), loginModel);

const atReset = (loginModel: LoginModel): ApplicationModel =>
  loggedOut(ApplicationRoute.ResetPassword({ token: Option.none() }), loginModel);

const login = (fields: Partial<LoginModel>): LoginModel => ({ ...initLoginModel(), ...fields });

const typedEmail = Valid({ value: email });

const typedPassword = Valid({ value: redactPassword("correct horse") });

const signIn = (submission: typeof Submission.Type): LoginModel =>
  login({ email: typedEmail, password: typedPassword, submission });

const signUp = (submission: typeof Submission.Type): LoginModel =>
  login({ mode: Mode.SignUp(), name: Valid({ value: "Sam" }), email: typedEmail, password: typedPassword, submission });

const requestReset = (submission: typeof Submission.Type): LoginModel =>
  login({ mode: Mode.RequestReset(), email: typedEmail, submission });

const chooseNewPassword = (submission: typeof Submission.Type): LoginModel =>
  login({
    mode: Mode.ChooseNewPassword({ token: redactResetToken("FreshTokenFromTheMail00") }),
    password: Valid({ value: redactPassword("a fresh browser password") }),
    submission,
  });

const failed = (problem: typeof AuthProblem.Type) => Submission.Failed({ problem });

// Logged in

const loggedIn = (
  route: typeof LoggedInRoute.Type,
  fields: Partial<Pick<typeof LoggedInModel.Type, "logout" | "onboardingModel" | "accountModel">>,
): ApplicationModel =>
  LoggedInModel({
    route,
    actor: sam,
    logout: Logout.Idle(),
    onboardingModel: initOnboardingModel(userId),
    accountModel: initAccountModel(userId),
    ...fields,
  });

const profile = { displayName: "Sam", countryCode: "MT" } as const;

const termsAcceptedAt = DateTime.makeUnsafe("2026-10-28T09:00:00Z");

const submittedAt = DateTime.makeUnsafe("2026-10-28T10:00:00Z");

const needsProfile: Progress = { state: "in-progress", next: ["profile"] };

const needsTerms: Progress = { state: "in-progress", profile, next: ["profile", "terms"] };

const ready: Progress = { state: "in-progress", profile, termsAcceptedAt, next: ["profile", "submit"] };

const finishing: Progress = { state: "finishing", profile, termsAcceptedAt, submittedAt, next: ["submit"] };

const completed: Progress = { state: "completed", profile, termsAcceptedAt, submittedAt, next: [] };

const expired: Progress = { state: "not-started", next: [] };

const onboarding = (model: OnboardingModel): ApplicationModel =>
  loggedIn(ApplicationRoute.Onboarding({ stopReminders: false }), { onboardingModel: model });

const loaded = (progress: Progress, fields: Partial<OnboardingModel> = {}): OnboardingModel => ({
  ...applyProgress(initOnboardingModel(userId), progress),
  ...fields,
});

const saveProfile = Intent.SaveProfile({ profile });

const account = (fields: Partial<AccountModel>): ApplicationModel =>
  loggedIn(ApplicationRoute.Account({ linkExpired: false }), {
    accountModel: { ...initAccountModel(userId), identity: Identity.Loaded({ email }), ...fields },
  });

const reauthenticating = (
  reauthentication: Reauthentication,
  link: SignInLink = SignInLink.NotSent(),
  fields: Partial<AccountModel> = {},
): ApplicationModel =>
  account({
    confirmation: email,
    deletion: Deletion.Reauthenticating({ commandId, reauthentication, link }),
    ...fields,
  });

const changing = (passwordChange: PasswordChange): ApplicationModel =>
  account({
    currentPassword: redactPassword("not the password"),
    newPassword: redactPassword("a fresh browser password"),
    passwordChange,
  });

const passwordFailed = (problem: PasswordChangeProblem): ApplicationModel =>
  account({ passwordChange: PasswordChange.Failed({ problem }) });

/**
 * Every state the views distinguish, from the Models' unions: each logged-out page, each login `Mode` and
 * `Submission`, each onboarding `PageScreen` with its optimistic and problem states, each account `Deletion` and
 * `PasswordChange` case, the not-found pages and the notices. A state the browser suite screenshots (`@shot`) is named
 * after its shot; three shots show the same state as another and are listed under both names.
 */
const states: ReadonlyArray<readonly [name: string, model: ApplicationModel]> = [
  // Logged-out pages and notices
  ["home", loggedOut(ApplicationRoute.Home())],
  ["deleted-notice", loggedOut(ApplicationRoute.Home(), initLoginModel(), Option.some(Notice.AccountDeleted()))],
  [
    "onboarding-deleted-notice",
    loggedOut(ApplicationRoute.Home(), initLoginModel(), Option.some(Notice.AccountDeleted())),
  ],
  ["not-found-logged-out", loggedOut(ApplicationRoute.NotFound({ path: "/missing" }))],

  // Login: sign in
  ["login", atLogin(initLoginModel())],
  ["password-login", atLogin(initLoginModel())],
  ["login-filled", atLogin(signIn(Submission.Idle()))],
  [
    "login-invalid",
    atLogin(login({ email: Invalid({ value: "sam", errors: ["Invalid email address"] }), password: typedPassword })),
  ],
  ["login-validating", atLogin(login({ email: Validating({ value: email }), password: typedPassword }))],
  ["login-submitting", atLogin(signIn(Submission.Submitting()))],
  ["login-refused", atLogin(signIn(failed(AuthProblem.InvalidCredentials())))],
  ["login-email-not-verified", atLogin(signIn(failed(AuthProblem.EmailNotVerified())))],
  ["login-unavailable", atLogin(signIn(failed(AuthProblem.Unavailable())))],
  ["login-too-many", atLogin(signIn(failed(AuthProblem.TooManyRequests())))],
  ["login-magic-link-sent", atLogin(signIn(Submission.SentMagicLink({ email })))],
  ["reset-done", atLogin(login({ submission: Submission.PasswordReset() }))],

  // Login: sign up
  ["sign-up", atLogin(login({ mode: Mode.SignUp() }))],
  ["sign-up-submitting", atLogin(signUp(Submission.Submitting()))],
  ["sign-up-rejected", atLogin(signUp(failed(AuthProblem.SignUpRejected())))],
  ["sign-up-sent", atLogin(signUp(Submission.SentVerification({ email })))],

  // Login: password reset
  ["reset-request-empty", atReset(login({ mode: Mode.RequestReset() }))],
  ["reset-request", atReset(requestReset(Submission.Idle()))],
  ["reset-sending", atReset(requestReset(Submission.Submitting()))],
  ["reset-sent", atReset(requestReset(Submission.SentPasswordReset({ email })))],
  [
    "reset-link-expired",
    atReset(login({ mode: Mode.RequestReset(), submission: failed(AuthProblem.ResetLinkInvalid()) })),
  ],
  ["reset-too-many", atReset(requestReset(failed(AuthProblem.TooManyRequests())))],
  ["reset-new-password", atReset(chooseNewPassword(Submission.Idle()))],
  [
    "reset-new-password-empty",
    atReset(
      login({
        mode: Mode.ChooseNewPassword({ token: redactResetToken("FreshTokenFromTheMail00") }),
        password: NotValidated({ value: redactPassword("") }),
      }),
    ),
  ],
  ["reset-saving", atReset(chooseNewPassword(Submission.Submitting()))],
  ["reset-password-rejected", atReset(chooseNewPassword(failed(AuthProblem.PasswordRejected())))],

  // Logged-in chrome
  ["not-found-logged-in", loggedIn(ApplicationRoute.NotFound({ path: "/missing" }), {})],
  ["signing-out", loggedIn(ApplicationRoute.NotFound({ path: "/missing" }), { logout: Logout.SigningOut() })],
  ["sign-out-failed", loggedIn(ApplicationRoute.NotFound({ path: "/missing" }), { logout: Logout.Failed() })],

  // Onboarding: page screens
  ["loading", onboarding(initOnboardingModel(userId))],
  [
    "failed",
    onboarding({ ...initOnboardingModel(userId), workflow: Workflow.Failed({ problem: Problem.Unavailable() }) }),
  ],
  [
    "failed-forbidden",
    onboarding({ ...initOnboardingModel(userId), workflow: Workflow.Failed({ problem: Problem.Forbidden() }) }),
  ],
  [
    "failed-signed-out",
    onboarding({ ...initOnboardingModel(userId), workflow: Workflow.Failed({ problem: Problem.SignedOut() }) }),
  ],
  [
    "failed-step-not-allowed",
    onboarding({
      ...initOnboardingModel(userId),
      workflow: Workflow.Failed({ problem: Problem.StepNotAllowed({ step: "terms" }) }),
    }),
  ],
  ["profile", onboarding(loaded(needsProfile))],
  [
    "profile-filled",
    onboarding(loaded(needsProfile, { displayName: Valid({ value: "Lin" }), countryCode: Valid({ value: "MT" }) })),
  ],
  [
    "profile-invalid",
    onboarding(
      loaded(needsProfile, {
        displayName: Invalid({ value: " ", errors: ["Display name is required"] }),
        countryCode: Valid({ value: "MT" }),
      }),
    ),
  ],
  [
    "profile-saving",
    onboarding(
      loaded(needsProfile, {
        displayName: Valid({ value: "Sam" }),
        countryCode: Valid({ value: "MT" }),
        action: Action.Sending({ intent: saveProfile, recorded: false }),
      }),
    ),
  ],
  ["terms", onboarding(loaded(needsTerms))],
  ["terms-predicted", onboarding(loaded(needsProfile, { action: Action.Predicting({ intent: saveProfile }) }))],
  ["terms-confirming", onboarding(loaded(needsProfile, { action: Action.Confirming({ intent: saveProfile }) }))],
  [
    "terms-accepting",
    onboarding(loaded(needsTerms, { action: Action.Sending({ intent: Intent.AcceptTerms(), recorded: false }) })),
  ],
  [
    "terms-refused",
    onboarding(loaded(needsTerms, { action: Action.Refused({ problem: Problem.StepNotAllowed({ step: "terms" }) }) })),
  ],
  [
    "terms-unconfirmed",
    onboarding(loaded(needsTerms, { action: Action.Unconfirmed({ intent: Intent.AcceptTerms(), commandId }) })),
  ],
  ["churned", onboarding(loaded({ ...needsTerms, state: "churned" }))],
  ["submit", onboarding(loaded(ready))],
  ["submit-predicted", onboarding(loaded(needsTerms, { action: Action.Predicting({ intent: Intent.AcceptTerms() }) }))],
  [
    "submit-submitting",
    onboarding(loaded(ready, { action: Action.Sending({ intent: Intent.Submit(), recorded: false }) })),
  ],
  ["submit-refused-forbidden", onboarding(loaded(ready, { action: Action.Refused({ problem: Problem.Forbidden() }) }))],
  ["finishing", onboarding(loaded(finishing))],
  ["finishing-predicted", onboarding(loaded(ready, { action: Action.Predicting({ intent: Intent.Submit() }) }))],
  [
    "finishing-unconfirmed",
    onboarding(loaded(finishing, { action: Action.Unconfirmed({ intent: Intent.Submit(), commandId }) })),
  ],
  ["resolution-required", onboarding(loaded({ ...finishing, accountWrite: "resolution-required", next: [] }))],
  ["abandoned", onboarding(loaded({ ...finishing, accountWrite: "abandoned", next: [] }))],
  ["completed", onboarding(loaded(completed))],
  ["onboarding-expired", onboarding(loaded(expired))],

  // Onboarding: reminder stop notices
  ["reminders-stopping", onboarding(loaded(needsProfile, { reminderStop: ReminderStop.Stopping() }))],
  ["reminders-stopped", onboarding(loaded(needsProfile, { reminderStop: ReminderStop.Stopped() }))],
  ["reminders-stopped-expired", onboarding(loaded(expired, { reminderStop: ReminderStop.Stopped() }))],
  ["reminders-not-needed", onboarding(loaded(finishing, { reminderStop: ReminderStop.NotNeeded() }))],
  [
    "reminders-failed",
    onboarding(loaded(needsProfile, { reminderStop: ReminderStop.Failed({ problem: Problem.Unavailable() }) })),
  ],

  // Account: identity and deletion
  [
    "account-loading",
    loggedIn(ApplicationRoute.Account({ linkExpired: false }), { accountModel: initAccountModel(userId) }),
  ],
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

  // Account: confirm it's you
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

  // Account: password change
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

const appRoot = Effect.acquireRelease(
  Effect.sync(() => {
    const container = document.createElement("div");
    document.body.append(container);

    return container;
  }),
  (container) => Effect.sync(() => container.remove()),
);

/** Renders the view of `model` through Foldkit's DOM renderer and prints its title and the normalized markup of the app root. */
const renderedMarkup = Effect.fnUntraced(function* (model: ApplicationModel) {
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
        Option.map((body) => normalizeDocument(title(model), body)),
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
