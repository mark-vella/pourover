/// <reference types="vite/client" />
// Transitional: holds the Effect UI app to the markup recorded before it moved to Effect UI; the migration's last unit deletes it.
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import type * as Scope from "effect/Scope";
import * as Socket from "effect/socket/Socket";
import * as String from "effect/String";
import { describe, expect } from "vitest";

import * as BrowserCase from "@effect/ui/html/testing/BrowserCase";
import * as Router from "@effect/ui/Router";
import * as Case from "@effect/ui/testing/Case";
import { it } from "@effect/vitest";

import type { Actor } from "@pourover/auth/Identity";
import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import type { Progress } from "@pourover/onboarding/Progress";
import { UserId } from "@pourover/onboarding/UserId";
import { Invalid, NotValidated, Valid, Validating } from "@pourover/ui-www/Field";

import { App, AppModel } from "./App.ts";
import { Notice } from "./domain/Notice.ts";
import { redactPassword } from "./domain/Password.ts";
import { redactResetToken } from "./domain/ResetToken.ts";
import { AccountPage } from "./pages/account/AccountPage.ts";
import {
  type AccountPageModel,
  Deletion,
  Identity,
  PasswordChange,
  PasswordChangeProblem,
  PasswordProblem,
  Reauthentication,
  SignInLink,
  initModel as initAccountModel,
} from "./pages/account/model.ts";
import { LoginPage } from "./pages/login/LoginPage.ts";
import {
  AuthProblem,
  type LoginPageModel,
  Mode,
  Submission,
  initModel as initLoginModel,
} from "./pages/login/model.ts";
import {
  Action,
  Intent,
  type OnboardingPageModel,
  Problem,
  ReminderStop,
  Workflow,
  initModel as initOnboardingModel,
} from "./pages/onboarding/model.ts";
import { OnboardingPage } from "./pages/onboarding/OnboardingPage.ts";
import { applyProgress } from "./pages/onboarding/update.ts";
import { ApplicationRoute, LoggedInRoute, LoggedOutRoute, LoginPageRoute } from "./routes.ts";
import { AuthSession, type AuthSessionService, AuthenticationUnavailable } from "./service/AuthSession.ts";
import { Onboarding } from "./service/Onboarding.ts";
import { normalizeDocument } from "./testing/normalizeHtml.ts";

const sam: Actor = { userId: "u-sam", role: "client", status: "created" };

const userId = UserId.make("u-sam");

const email = "sam@example.com";

const commandId = ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

// Nothing a state starts answers, so no reply changes the state before it is printed.
const pending = Effect.never;

const authSession = (signOut: AuthSessionService["signOut"]) =>
  Layer.succeed(AuthSession, {
    current: pending,
    signIn: () => pending,
    signUp: () => pending,
    sendMagicLink: () => pending,
    signOut,
    signedInEmail: pending,
    requestPasswordReset: () => pending,
    resetPassword: () => pending,
    changePassword: () => pending,
  });

// The watch dials a socket that never answers, so no frame changes the onboarding page either.
const silentSocket = Layer.succeed(Socket.WebSocketConstructor, () => ({
  readyState: 1,
  addEventListener: () => {},
  removeEventListener: () => {},
  close: () => {},
  send: () => {},
}));

const onboarding = Layer.merge(
  Onboarding.layerAt("https://app.test").pipe(Layer.provide([FetchHttpClient.layer, silentSocket])),
  Layer.succeed(Onboarding, {
    start: () => pending,
    saveProfile: () => pending,
    acceptTerms: () => pending,
    submit: () => pending,
    stopReminders: () => pending,
    deleteAccount: () => pending,
  }),
);

const services = (signOut: AuthSessionService["signOut"] = pending) => Layer.merge(authSession(signOut), onboarding);

const routerAt = (route: ApplicationRoute) =>
  Router.memory({ routes: ApplicationRoute, url: ApplicationRoute.print(route) });

const container = Effect.acquireRelease(
  Effect.sync(() => {
    const element = document.createElement("div");
    document.body.append(element);

    return element;
  }),
  (element) => Effect.sync(() => element.remove()),
);

/** Completes once `element` holds `selector`, or `text` when given one, waiting through the renders that bring it. */
const holds = (element: Element, selector: string, text?: string) =>
  Effect.callback<void>((resume) => {
    const isShown = () =>
      Array.some(Array.fromIterable(element.querySelectorAll(selector)), (found) =>
        text === undefined ? true : String.includes(text)(found.textContent),
      );

    const observer = new MutationObserver(() => {
      if (isShown()) {
        observer.disconnect();
        resume(Effect.void);
      }
    });

    observer.observe(element, { childList: true, subtree: true, characterData: true });

    if (isShown()) {
      observer.disconnect();
      resume(Effect.void);
    }

    return Effect.sync(() => observer.disconnect());
  });

/** One page mounted on its own at a state, which the state's app root then shows in its page's place. */
type PageAt = Effect.Effect<Element, never, Scope.Scope>;

/** The root element of a page the case mounts in a container of its own. */
const pageRootOf = Effect.fnUntraced(function* (mount: (host: Element) => Effect.Effect<unknown, never, Scope.Scope>) {
  const host = yield* container;

  yield* mount(host);

  return yield* Effect.orDie(Effect.fromNullishOr(host.firstElementChild));
});

const loginAt = (route: LoginPageRoute, model: LoginPageModel): PageAt =>
  pageRootOf((host) => {
    const { golden } = Case.make(LoginPage, {
      golden: { props: { initialRoute: route }, model, layer: Layer.merge(services(), routerAt(route)) },
    });

    return BrowserCase.mount(golden, host);
  });

const onboardingAt = (model: OnboardingPageModel): PageAt =>
  pageRootOf((host) => {
    const route = ApplicationRoute.Onboarding();

    const { golden } = Case.make(OnboardingPage, {
      golden: { props: { initialRoute: route, userId }, model, layer: Layer.merge(services(), routerAt(route)) },
    });

    return BrowserCase.mount(golden, host);
  });

const accountAt = (model: AccountPageModel): PageAt =>
  pageRootOf((host) => {
    const route = ApplicationRoute.Account();

    const { golden } = Case.make(AccountPage, {
      golden: { props: { initialRoute: route, userId }, model, layer: Layer.merge(services(), routerAt(route)) },
    });

    return BrowserCase.mount(golden, host);
  });

/**
 * A state of the whole app: the root's Model, the page the shell shows at it, and how sign-out answers. Effect UI starts
 * a child only from its own `init`, so a page's state is mounted on its own and shown in the place the real shell gave
 * its page; a signing-out state clicks the real shell's button.
 */
type State = Readonly<{
  app: AppModel;
  page: Option.Option<PageAt>;
  signOut: Option.Option<SignOutAt>;
}>;

/** How sign-out answers once the shell's button is clicked, and what the shell then shows. */
type SignOutAt = Readonly<{ answer: AuthSessionService["signOut"]; selector: string; text: string }>;

const loggedOut = (route: LoggedOutRoute, notice: Option.Option<Notice> = Option.none()): State => ({
  app: AppModel.LoggedOut({ route, address: route, notice }),
  page: Option.none(),
  signOut: Option.none(),
});

const atLogin = (model: LoginPageModel): State => ({
  ...loggedOut(LoggedOutRoute.Login()),
  page: Option.some(loginAt(LoginPageRoute.Login(), model)),
});

const atReset = (model: LoginPageModel): State => ({
  ...loggedOut(LoggedOutRoute.ResetPassword()),
  page: Option.some(loginAt(LoginPageRoute.ResetPassword(), model)),
});

const loggedIn = (route: LoggedInRoute, page: Option.Option<PageAt> = Option.none()): State => ({
  app: AppModel.LoggedIn({ route, address: route, actor: sam }),
  page,
  signOut: Option.none(),
});

const onboardingState = (model: OnboardingPageModel): State =>
  loggedIn(LoggedInRoute.Onboarding(), Option.some(onboardingAt(model)));

const accountState = (model: AccountPageModel): State =>
  loggedIn(LoggedInRoute.Account(), Option.some(accountAt(model)));

// Logged out

const login = (fields: Partial<LoginPageModel>): LoginPageModel => ({ ...initLoginModel(), ...fields });

const typedEmail = Valid({ value: email });

const typedPassword = Valid({ value: redactPassword("correct horse") });

const signIn = (submission: Submission): LoginPageModel =>
  login({ email: typedEmail, password: typedPassword, submission });

const signUp = (submission: Submission): LoginPageModel =>
  login({ mode: Mode.SignUp(), name: Valid({ value: "Sam" }), email: typedEmail, password: typedPassword, submission });

const requestReset = (submission: Submission): LoginPageModel =>
  login({ mode: Mode.RequestReset(), email: typedEmail, submission });

const chooseNewPassword = (submission: Submission): LoginPageModel =>
  login({
    mode: Mode.ChooseNewPassword({ token: redactResetToken("FreshTokenFromTheMail00") }),
    password: Valid({ value: redactPassword("a fresh browser password") }),
    submission,
  });

const failed = (problem: AuthProblem) => Submission.Failed({ problem });

// Onboarding

const profile = { displayName: "Sam", countryCode: "MT" } as const;

const termsAcceptedAt = DateTime.makeUnsafe("2026-10-28T09:00:00Z");

const submittedAt = DateTime.makeUnsafe("2026-10-28T10:00:00Z");

const needsProfile: Progress = { state: "in-progress", next: ["profile"] };

const needsTerms: Progress = { state: "in-progress", profile, next: ["profile", "terms"] };

const ready: Progress = { state: "in-progress", profile, termsAcceptedAt, next: ["profile", "submit"] };

const finishing: Progress = { state: "finishing", profile, termsAcceptedAt, submittedAt, next: ["submit"] };

const completed: Progress = { state: "completed", profile, termsAcceptedAt, submittedAt, next: [] };

const expired: Progress = { state: "not-started", next: [] };

const initialOnboarding = initOnboardingModel(userId, LoggedInRoute.Onboarding());

const stopped = (problem: Problem): OnboardingPageModel => ({
  ...initialOnboarding,
  workflow: Workflow.Failed({ problem }),
});

const loaded = (progress: Progress, fields: Partial<OnboardingPageModel> = {}): OnboardingPageModel => ({
  ...applyProgress(initialOnboarding, progress),
  ...fields,
});

const saveProfile = Intent.SaveProfile({ profile });

// Account

const initialAccount = initAccountModel(userId, LoggedInRoute.Account());

const account = (fields: Partial<AccountPageModel>): AccountPageModel => ({
  ...initialAccount,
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

const atMissingSigningOut = (signOut: SignOutAt): State => ({
  ...loggedIn(LoggedInRoute.NotFound({ params: { "*": "missing" } })),
  signOut: Option.some(signOut),
});

/**
 * Every state the views distinguish: each logged-out page, each login `Mode` and `Submission`, each onboarding screen
 * with its optimistic and problem states, each account `Deletion` and `PasswordChange` case, the not-found pages and
 * the notices. A state the browser suite screenshots (`@shot`) is named after its shot; three shots show the same state
 * as another and are listed under both names.
 */
const states: ReadonlyArray<readonly [name: string, state: State]> = [
  // Logged-out pages and notices
  ["home", loggedOut(LoggedOutRoute.Home())],
  ["deleted-notice", loggedOut(LoggedOutRoute.Home(), Option.some(Notice.AccountDeleted()))],
  ["onboarding-deleted-notice", loggedOut(LoggedOutRoute.Home(), Option.some(Notice.AccountDeleted()))],
  ["not-found-logged-out", loggedOut(LoggedOutRoute.NotFound({ params: { "*": "missing" } }))],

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
  ["not-found-logged-in", loggedIn(LoggedInRoute.NotFound({ params: { "*": "missing" } }))],
  ["signing-out", atMissingSigningOut({ answer: pending, selector: "nav button", text: "Signing out..." })],
  [
    "sign-out-failed",
    atMissingSigningOut({
      answer: Effect.fail(AuthenticationUnavailable.make({})),
      selector: "[role=alert]",
      text: "We could not confirm that you signed out.",
    }),
  ],

  // Onboarding: page screens
  ["loading", onboardingState(initialOnboarding)],
  ["failed", onboardingState(stopped(Problem.Unavailable()))],
  ["failed-forbidden", onboardingState(stopped(Problem.Forbidden()))],
  ["failed-signed-out", onboardingState(stopped(Problem.SignedOut()))],
  ["failed-step-not-allowed", onboardingState(stopped(Problem.StepNotAllowed({ step: "terms" })))],
  ["profile", onboardingState(loaded(needsProfile))],
  [
    "profile-filled",
    onboardingState(
      loaded(needsProfile, { displayName: Valid({ value: "Lin" }), countryCode: Valid({ value: "MT" }) }),
    ),
  ],
  [
    "profile-invalid",
    onboardingState(
      loaded(needsProfile, {
        displayName: Invalid({ value: " ", errors: ["Display name is required"] }),
        countryCode: Valid({ value: "MT" }),
      }),
    ),
  ],
  [
    "profile-saving",
    onboardingState(
      loaded(needsProfile, {
        displayName: Valid({ value: "Sam" }),
        countryCode: Valid({ value: "MT" }),
        action: Action.Sending({ intent: saveProfile, recorded: false }),
      }),
    ),
  ],
  ["terms", onboardingState(loaded(needsTerms))],
  ["terms-predicted", onboardingState(loaded(needsProfile, { action: Action.Predicting({ intent: saveProfile }) }))],
  ["terms-confirming", onboardingState(loaded(needsProfile, { action: Action.Confirming({ intent: saveProfile }) }))],
  [
    "terms-accepting",
    onboardingState(loaded(needsTerms, { action: Action.Sending({ intent: Intent.AcceptTerms(), recorded: false }) })),
  ],
  [
    "terms-refused",
    onboardingState(
      loaded(needsTerms, { action: Action.Refused({ problem: Problem.StepNotAllowed({ step: "terms" }) }) }),
    ),
  ],
  [
    "terms-unconfirmed",
    onboardingState(loaded(needsTerms, { action: Action.Unconfirmed({ intent: Intent.AcceptTerms(), commandId }) })),
  ],
  ["churned", onboardingState(loaded({ ...needsTerms, state: "churned" }))],
  ["submit", onboardingState(loaded(ready))],
  [
    "submit-predicted",
    onboardingState(loaded(needsTerms, { action: Action.Predicting({ intent: Intent.AcceptTerms() }) })),
  ],
  [
    "submit-submitting",
    onboardingState(loaded(ready, { action: Action.Sending({ intent: Intent.Submit(), recorded: false }) })),
  ],
  [
    "submit-refused-forbidden",
    onboardingState(loaded(ready, { action: Action.Refused({ problem: Problem.Forbidden() }) })),
  ],
  ["finishing", onboardingState(loaded(finishing))],
  ["finishing-predicted", onboardingState(loaded(ready, { action: Action.Predicting({ intent: Intent.Submit() }) }))],
  [
    "finishing-unconfirmed",
    onboardingState(loaded(finishing, { action: Action.Unconfirmed({ intent: Intent.Submit(), commandId }) })),
  ],
  ["resolution-required", onboardingState(loaded({ ...finishing, accountWrite: "resolution-required", next: [] }))],
  ["abandoned", onboardingState(loaded({ ...finishing, accountWrite: "abandoned", next: [] }))],
  ["completed", onboardingState(loaded(completed))],
  ["onboarding-expired", onboardingState(loaded(expired))],

  // Onboarding: reminder stop notices
  ["reminders-stopping", onboardingState(loaded(needsProfile, { reminderStop: ReminderStop.Stopping() }))],
  ["reminders-stopped", onboardingState(loaded(needsProfile, { reminderStop: ReminderStop.Stopped() }))],
  ["reminders-stopped-expired", onboardingState(loaded(expired, { reminderStop: ReminderStop.Stopped() }))],
  ["reminders-not-needed", onboardingState(loaded(finishing, { reminderStop: ReminderStop.NotNeeded() }))],
  [
    "reminders-failed",
    onboardingState(loaded(needsProfile, { reminderStop: ReminderStop.Failed({ problem: Problem.Unavailable() }) })),
  ],

  // Account: identity and deletion
  ["account-loading", accountState(initialAccount)],
  ["account-identity-unavailable", accountState(account({ identity: Identity.Unavailable() }))],
  ["account", accountState(account({}))],
  ["account-password", accountState(account({}))],
  ["account-typed", accountState(account({ confirmation: email }))],
  ["account-confirmed", accountState(account({ confirmation: "SAM@EXAMPLE.COM" }))],
  ["account-link-expired", accountState(account({ deletion: Deletion.LinkExpired() }))],
  ["account-deleting", accountState(account({ confirmation: email, deletion: Deletion.Deleting() }))],
  [
    "account-deleting-after-sign-in",
    accountState(account({ confirmation: email, deletion: Deletion.DeletingAfterSignIn() })),
  ],
  ["account-resending", accountState(account({ confirmation: email, deletion: Deletion.Resending() }))],
  ["account-refused", accountState(account({ confirmation: email, deletion: Deletion.Refused() }))],
  [
    "account-unconfirmed",
    accountState(account({ confirmation: email, deletion: Deletion.Unconfirmed({ commandId }) })),
  ],
  ["account-signing-out", accountState(account({ confirmation: email, deletion: Deletion.SigningOut() }))],
  ["account-sign-out-failed", accountState(account({ confirmation: email, deletion: Deletion.SignOutFailed() }))],

  // Account: confirm it's you
  ["account-confirm-you", accountState(reauthenticating(Reauthentication.Asked()))],
  [
    "account-confirm-you-typed",
    accountState(
      reauthenticating(Reauthentication.Asked(), SignInLink.NotSent(), { password: redactPassword("correct horse") }),
    ),
  ],
  ["account-took-too-long", accountState(reauthenticating(Reauthentication.TookTooLong()))],
  [
    "account-checking-password",
    accountState(
      reauthenticating(Reauthentication.CheckingPassword(), SignInLink.NotSent(), {
        password: redactPassword("correct horse"),
      }),
    ),
  ],
  [
    "account-wrong-password",
    accountState(reauthenticating(Reauthentication.RefusedPassword({ problem: PasswordProblem.Wrong() }))),
  ],
  [
    "account-password-unverified",
    accountState(reauthenticating(Reauthentication.RefusedPassword({ problem: PasswordProblem.Unverified() }))),
  ],
  [
    "account-password-unchecked",
    accountState(reauthenticating(Reauthentication.RefusedPassword({ problem: PasswordProblem.Unchecked() }))),
  ],
  ["account-sending-link", accountState(reauthenticating(Reauthentication.SendingLink()))],
  [
    "account-confirm-you-link-sent",
    accountState(reauthenticating(Reauthentication.SentLink(), SignInLink.CoolingDown())),
  ],
  ["account-link-resendable", accountState(reauthenticating(Reauthentication.SentLink(), SignInLink.Resendable()))],
  ["account-link-not-sent", accountState(reauthenticating(Reauthentication.LinkNotSent()))],

  // Account: password change
  ["account-password-typed", accountState(changing(PasswordChange.Idle()))],
  ["account-password-changing", accountState(changing(PasswordChange.Changing()))],
  ["account-password-changed", accountState(account({ passwordChange: PasswordChange.Changed() }))],
  ["account-password-wrong", accountState(passwordFailed(PasswordChangeProblem.Wrong()))],
  ["account-password-none", accountState(passwordFailed(PasswordChangeProblem.NoPassword()))],
  ["account-password-rejected", accountState(passwordFailed(PasswordChangeProblem.Rejected()))],
  ["account-password-too-many", accountState(passwordFailed(PasswordChangeProblem.TooManyRequests()))],
  ["account-password-signed-out", accountState(passwordFailed(PasswordChangeProblem.SignedOut()))],
  ["account-password-unavailable", accountState(passwordFailed(PasswordChangeProblem.Unavailable()))],
];

/** Where each shell places its page, from the app root. */
const pageSlot = (app: AppModel): string =>
  AppModel.guards.LoggedIn(app) ? ":scope > div > main.py-8" : ":scope > div.py-8";

/** Mounts the real app at `state` and prints the document's title and the normalized markup of the app root. */
const renderedMarkup = Effect.fnUntraced(function* ({ app, page, signOut }: State) {
  const shownPage = yield* Effect.transposeOption(page);
  const host = yield* container;
  const props = { route: app.address, maybeActor: AppModel.guards.LoggedIn(app) ? Option.some(sam) : Option.none() };
  const answer = Option.match(signOut, { onNone: () => pending, onSome: (clicked) => clicked.answer });
  const layer = Layer.merge(services(answer), routerAt(app.address));
  const { golden } = Case.make(App, { golden: { props, model: app, layer } });

  yield* BrowserCase.mount(golden, host);

  const appRoot = yield* Effect.orDie(Effect.fromNullishOr(host.firstElementChild));

  if (Option.isSome(signOut)) {
    const button = yield* Effect.orDie(Effect.fromNullishOr(appRoot.querySelector<HTMLElement>("nav button")));

    yield* Effect.sync(() => button.click());
    yield* holds(appRoot, signOut.value.selector, signOut.value.text);
  }

  if (Option.isSome(shownPage)) {
    yield* holds(appRoot, `${pageSlot(app)} > *`);

    const slot = yield* Effect.orDie(Effect.fromNullishOr(appRoot.querySelector(pageSlot(app))));

    // Each page goes back to the host that owns it before either unmounts.
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const placed = Array.fromIterable(slot.childNodes);
        const owner = shownPage.value.parentElement;

        slot.replaceChildren(shownPage.value);

        return { placed, owner };
      }),
      ({ placed, owner }) =>
        Effect.sync(() => {
          owner?.replaceChildren(shownPage.value);
          slot.replaceChildren(...placed);
        }),
    );
  }

  return normalizeDocument(document.title, appRoot);
}, Effect.scoped);

describe("golden markup", () => {
  it.effect.each(states)("%s renders its recorded markup", ([name, state]) =>
    Effect.gen(function* () {
      const markup = yield* renderedMarkup(state);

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
