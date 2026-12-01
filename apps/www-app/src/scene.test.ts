import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { Valid } from "foldkit/fieldValidation";
import {
  Command,
  Navigation,
  click,
  expect,
  given,
  label,
  role,
  scene,
  selector,
  submit,
  text,
  type,
} from "foldkit/scene";
import { withBlock } from "foldkit/story";
import { modifyFields } from "foldkit/struct";
import * as Url from "foldkit/url";
import { describe } from "vitest";

import { it } from "@effect/vitest";

import { UserId } from "@pourover/onboarding/UserId";

import { DeleteAccount, LoadSignedInEmail, SignOutAfterDeletion } from "./blocks/loggedIn/blocks/account/command.ts";
import { AccountBlock } from "./blocks/loggedIn/blocks/account/index.ts";
import { initModel as initAccountModel } from "./blocks/loggedIn/blocks/account/init.ts";
import { StartOnboarding, StopReminders } from "./blocks/loggedIn/blocks/onboarding/command.ts";
import { OnboardingBlock } from "./blocks/loggedIn/blocks/onboarding/index.ts";
import { initModel as initOnboardingModel } from "./blocks/loggedIn/blocks/onboarding/init.ts";
import { Workflow } from "./blocks/loggedIn/blocks/onboarding/model.ts";
import { SignOut } from "./blocks/loggedIn/command.ts";
import { LoggedInBlock } from "./blocks/loggedIn/index.ts";
import { Model as LoggedInModel, Logout } from "./blocks/loggedIn/model.ts";
import { SignIn } from "./blocks/loggedOut/blocks/login/command.ts";
import { LoginBlock } from "./blocks/loggedOut/blocks/login/index.ts";
import { initModel as initLoginModel } from "./blocks/loggedOut/blocks/login/init.ts";
import { Model as LoggedOutModel } from "./blocks/loggedOut/model.ts";
import { RedirectToHome, RedirectToLogin, RedirectToOnboarding } from "./command.ts";
import { redactPassword } from "./domain/Password.ts";
import type { Flags } from "./flags.ts";
import { ApplicationBlock, layer } from "./index.ts";
import { Message } from "./message.ts";
import { ApplicationRoute } from "./route.ts";

const sam = { userId: "u-sam", role: "client", status: "created" } as const;

const url = (path: string) => Option.getOrThrow(Url.fromString(`https://app.test${path}`));

const atLogin = LoggedOutModel({
  route: ApplicationRoute.Login({ stopReminders: false }),
  maybeNotice: Option.none(),
  loginModel: modifyFields(initLoginModel(), {
    email: () => Valid({ value: "sam@example.com" }),
    password: () => Valid({ value: redactPassword("correct horse") }),
  }),
});

const atLoginFromStopLink = LoggedOutModel({
  route: ApplicationRoute.Login({ stopReminders: true }),
  maybeNotice: Option.none(),
  loginModel: modifyFields(atLogin.loginModel, { stopReminders: () => true }),
});

const atOnboarding = LoggedInModel({
  route: ApplicationRoute.Onboarding({ stopReminders: false }),
  actor: sam,
  logout: Logout.Idle(),
  onboardingModel: modifyFields(initOnboardingModel(UserId.make("u-sam")), {
    workflow: () => Workflow.Loaded({ progress: { state: "in-progress", next: ["profile"] } }),
  }),
  accountModel: initAccountModel(UserId.make("u-sam")),
});

const needsProfile = { state: "in-progress", next: ["profile"] } as const;

const remindersOff = "Reminder emails are off. You can still finish onboarding whenever you like.";

const application = { block: ApplicationBlock, layer };

const routed = { ...application, routing: { onUrlChange: (changed: Url.Url) => Message.ChangedUrl({ url: changed }) } };

const initialModel = (flags: typeof Flags.Type, path: string) =>
  withBlock(application, (app) => app.init(flags, url(path)).model);

describe("application", () => {
  it.effect("a successful sign-in lands on onboarding, which starts the workflow", () =>
    scene(
      routed,
      given(atLogin),
      submit(role("form")),
      Command.expectExact(SignIn),
      Command.resolve(SignIn, LoginBlock.Message.SucceededSignIn({ actor: sam })),
      Command.expectExact(RedirectToOnboarding, StartOnboarding),
      Command.resolveAll(
        [RedirectToOnboarding, Message.CompletedRedirectToOnboarding()],
        [StartOnboarding, OnboardingBlock.Message.SucceededStartOnboarding()],
      ),
      Navigation.changedUrl("/onboarding"),
      Command.expectNone(),
      expect(selector("#onboarding-announcer")).toHaveText("Loading your onboarding..."),
      expect(role("button", { name: "Sign Out" })).toExist(),
    ),
  );

  it.effect("signing in from the mail's stop link stops reminders once, then confirms it on the onboarding page", () =>
    scene(
      routed,
      given(atLoginFromStopLink),
      submit(role("form")),
      Command.resolve(SignIn, LoginBlock.Message.SucceededSignIn({ actor: sam })),
      Command.expectExact(RedirectToOnboarding, StartOnboarding, StopReminders({ userId: UserId.make("u-sam") })),
      Command.resolveAll(
        [RedirectToOnboarding, Message.CompletedRedirectToOnboarding()],
        [StartOnboarding, OnboardingBlock.Message.SucceededStartOnboarding()],
        [StopReminders, OnboardingBlock.Message.SucceededStopReminders({ progress: needsProfile })],
      ),
      Navigation.changedUrl("/onboarding"),
      Command.expectNone(),
      expect(text(remindersOff)).toHaveAttr("role", "status"),
    ),
  );

  it.effect(
    "a signed-in visitor who follows the stop link stops reminders once, and the redirect clears the link",
    () =>
      scene(
        routed,
        given(atOnboarding),
        Navigation.changedUrl("/onboarding?stop-reminders"),
        Command.expectExact(RedirectToOnboarding, StopReminders({ userId: UserId.make("u-sam") })),
        expect(text("Turning off reminder emails...")).toHaveAttr("role", "status"),
        Command.keepPending(StopReminders({ userId: UserId.make("u-sam") })),
        Command.resolve(RedirectToOnboarding, Message.CompletedRedirectToOnboarding()),
        Navigation.changedUrl("/onboarding"),
        Command.expectExact(StopReminders),
        Command.resolve(StopReminders, OnboardingBlock.Message.SucceededStopReminders({ progress: needsProfile })),
        expect(text(remindersOff)).toHaveAttr("role", "status"),
        expect(role("heading", { name: "Tell us about you" })).toExist(),
      ),
  );

  it.effect("a signed-out visitor who follows the stop link is redirected to the login page with the link", () =>
    Effect.flatMap(initialModel({ maybeActor: Option.none() }, "/"), (initial) =>
      scene(
        routed,
        given(initial),
        Navigation.changedUrl("/onboarding?stop-reminders"),
        Command.expectExact(RedirectToLogin({ stopReminders: true })),
        Command.resolve(RedirectToLogin, Message.CompletedRedirectToLogin()),
        Navigation.changedUrl("/login?stop-reminders="),
        Command.expectNone(),
        expect(role("heading", { name: "Sign In" })).toExist(),
      ),
    ),
  );

  it.effect("signing out waits for the answer, offers a retry when it fails, and returns home once it succeeds", () =>
    scene(
      application,
      given(atOnboarding),
      click(role("button", { name: "Sign Out" })),
      Command.expectExact(SignOut),
      expect(role("button", { name: "Signing out..." })).toBeDisabled(),
      expect(role("heading", { name: "Tell us about you" })).toExist(),
      Command.resolve(SignOut, LoggedInBlock.Message.FailedSignOut()),
      expect(role("alert")).toContainText("We could not confirm that you signed out. You may still be signed in."),
      expect(role("heading", { name: "Tell us about you" })).toExist(),
      expect(role("heading", { name: "Welcome to Pourover" })).not.toExist(),
      click(role("button", { name: "Try again" })),
      Command.expectExact(SignOut),
      expect(role("button", { name: "Signing out..." })).toBeDisabled(),
      expect(role("alert")).not.toExist(),
      Command.resolve(SignOut, LoggedInBlock.Message.SucceededSignOut()),
      Command.expectExact(RedirectToHome),
      Command.resolve(RedirectToHome, Message.CompletedRedirectToHome()),
      expect(role("heading", { name: "Welcome to Pourover" })).toExist(),
    ),
  );

  it.effect("returning to onboarding shows no stale screen before the watch's first frame", () =>
    scene(
      routed,
      given(
        modifyFields(atOnboarding, {
          onboardingModel: (onboarding) =>
            modifyFields(onboarding, {
              workflow: () => Workflow.Loaded({ progress: { state: "not-started", next: [] } }),
            }),
        }),
      ),
      expect(text("Your account stays", { exact: false })).toExist(),
      Navigation.changedUrl("/account"),
      Command.resolve(
        LoadSignedInEmail,
        AccountBlock.Message.SucceededLoadSignedInEmail({ maybeEmail: Option.some("sam@example.com") }),
      ),
      Navigation.changedUrl("/onboarding"),
      expect(text("Your account stays", { exact: false })).not.toExist(),
      expect(selector("#onboarding-announcer")).toHaveText("Loading your onboarding..."),
    ),
  );

  it.effect(
    "a sign-in link that expired or was already used lands on the account page, says so and clears the address",
    () =>
      Effect.flatMap(initialModel({ maybeActor: Option.some(sam) }, "/account?error=INVALID_TOKEN"), (initial) =>
        scene(
          routed,
          given(initial),
          expect(role("alert")).toContainText(
            "That sign-in link has expired or was already used. To delete your account, type your email address again.",
          ),
          Navigation.changedUrl("/account"),
          Command.expectNone(),
          expect(role("alert")).toContainText(
            "That sign-in link has expired or was already used. To delete your account, type your email address again.",
          ),
        ),
      ),
  );

  it.effect("the account link opens the account page, and a deletion signs out onto the deleted notice", () =>
    scene(
      routed,
      given(atOnboarding),
      expect(role("link", { name: "Account" })).toHaveAttr("href", "/account"),
      Navigation.changedUrl("/account"),
      Command.expectExact(LoadSignedInEmail),
      expect(text("Loading your account details...")).toExist(),
      Command.resolve(
        LoadSignedInEmail,
        AccountBlock.Message.SucceededLoadSignedInEmail({ maybeEmail: Option.some("sam@example.com") }),
      ),
      expect(text("Signed in as sam@example.com")).toExist(),
      type(label("To confirm, type your email address, sam@example.com"), "sam@example.com"),
      click(role("button", { name: "Delete my account" })),
      Command.expectExact(DeleteAccount({ userId: UserId.make("u-sam"), resend: Option.none() })),
      Command.resolve(DeleteAccount, AccountBlock.Message.SucceededDeleteAccount()),
      Command.expectExact(SignOutAfterDeletion),
      Command.resolve(SignOutAfterDeletion, AccountBlock.Message.SucceededSignOutAfterDeletion()),
      Command.expectExact(RedirectToHome),
      Command.resolve(RedirectToHome, Message.CompletedRedirectToHome()),
      Navigation.changedUrl("/"),
      expect(text("Your account has been deleted.")).toHaveAttr("role", "status"),
      expect(role("heading", { name: "Welcome to Pourover" })).toExist(),
      expect(role("link", { name: "Account" })).not.toExist(),
    ),
  );

  it.effect("the account page asks who is signed in once, and not again while that read runs or after it", () =>
    scene(
      routed,
      given(atOnboarding),
      Navigation.changedUrl("/account"),
      Command.expectExact(LoadSignedInEmail),
      Command.keepPending(LoadSignedInEmail),
      Navigation.changedUrl("/onboarding"),
      Navigation.changedUrl("/account"),
      Command.expectExact(LoadSignedInEmail),
      Command.resolve(
        LoadSignedInEmail,
        AccountBlock.Message.SucceededLoadSignedInEmail({ maybeEmail: Option.some("sam@example.com") }),
      ),
      Navigation.changedUrl("/onboarding"),
      Navigation.changedUrl("/account"),
      Command.expectNone(),
      expect(text("Signed in as sam@example.com")).toExist(),
    ),
  );

  it.effect("a signed-out visitor who opens the account address is redirected to the login page", () =>
    Effect.flatMap(initialModel({ maybeActor: Option.none() }, "/"), (initial) =>
      scene(
        routed,
        given(initial),
        Navigation.changedUrl("/account"),
        Command.expectExact(RedirectToLogin({ stopReminders: false })),
        Command.resolve(RedirectToLogin, Message.CompletedRedirectToLogin()),
        Navigation.changedUrl("/login"),
        expect(role("heading", { name: "Sign In" })).toExist(),
      ),
    ),
  );
});
