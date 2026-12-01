import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import { withBlock } from "foldkit/story";
import * as Url from "foldkit/url";

import { describe, expect, it } from "@effect/vitest";

import { RedirectToAccount, RedirectToLogin, RedirectToOnboarding } from "./command.ts";
import { ApplicationBlock, layer } from "./index.ts";
import { ApplicationRoute } from "./route.ts";

const sam = { userId: "u-sam", role: "client", status: "created" } as const;

const application = { block: ApplicationBlock, layer };

const url = (href: string) => Option.getOrThrow(Url.fromString(href));

const commandsOf = (commands: ReadonlyArray<{ readonly name: string; readonly args?: unknown }> | undefined) =>
  Array.map(commands ?? [], ({ name, args }) => ({ name, args }));

describe("application init", () => {
  it.effect("sends a signed-out visitor of /onboarding to the login page", () =>
    withBlock(application, (app) => {
      const init_ = app.init({ maybeActor: Option.none() }, url("https://app.test/onboarding"));

      expect({ tag: init_.model._tag, route: init_.model.route, commands: commandsOf(init_.commands) }).toStrictEqual({
        tag: "LoggedOut",
        route: ApplicationRoute.Login({ stopReminders: false }),
        commands: [{ name: RedirectToLogin.name, args: { stopReminders: false } }],
      });
    }),
  );

  it.effect("keeps a signed-in visitor on /account and asks who is signed in", () =>
    withBlock(application, (app) => {
      const init_ = app.init({ maybeActor: Option.some(sam) }, url("https://app.test/account"));

      expect({ tag: init_.model._tag, route: init_.model.route, commands: commandsOf(init_.commands) }).toStrictEqual({
        tag: "LoggedIn",
        route: ApplicationRoute.Account({ linkExpired: false }),
        commands: [
          { name: "LoggedIn/onboardingModel/StartOnboarding", args: { userId: "u-sam" } },
          { name: "LoggedIn/accountModel/LoadSignedInEmail", args: undefined },
        ],
      });
    }),
  );

  it.effect(
    "keeps a signed-in visitor whose sign-in link failed on /account, and clears the error from the address",
    () =>
      withBlock(application, (app) => {
        const init_ = app.init({ maybeActor: Option.some(sam) }, url("https://app.test/account?error=INVALID_TOKEN"));

        expect({ route: init_.model.route, commands: commandsOf(init_.commands) }).toStrictEqual({
          route: ApplicationRoute.Account({ linkExpired: true }),
          commands: [
            { name: "LoggedIn/onboardingModel/StartOnboarding", args: { userId: "u-sam" } },
            { name: "LoggedIn/accountModel/LoadSignedInEmail", args: undefined },
            { name: RedirectToAccount.name, args: undefined },
          ],
        });
      }),
  );

  it.effect("sends a signed-in visitor of / to onboarding and starts the workflow for the actor", () =>
    withBlock(application, (app) => {
      const init_ = app.init({ maybeActor: Option.some(sam) }, url("https://app.test/"));

      expect({ tag: init_.model._tag, route: init_.model.route, commands: commandsOf(init_.commands) }).toStrictEqual({
        tag: "LoggedIn",
        route: ApplicationRoute.Onboarding({ stopReminders: false }),
        commands: [
          { name: "LoggedIn/onboardingModel/StartOnboarding", args: { userId: "u-sam" } },
          { name: RedirectToOnboarding.name, args: undefined },
        ],
      });
    }),
  );

  it.effect(
    "stops reminders once for a signed-in visitor of the mail's link, then clears the link from the address",
    () =>
      withBlock(application, (app) => {
        const init_ = app.init({ maybeActor: Option.some(sam) }, url("https://app.test/onboarding?stop-reminders"));

        expect({ tag: init_.model._tag, commands: commandsOf(init_.commands) }).toStrictEqual({
          tag: "LoggedIn",
          commands: [
            { name: "LoggedIn/onboardingModel/StartOnboarding", args: { userId: "u-sam" } },
            { name: "LoggedIn/onboardingModel/StopReminders", args: { userId: "u-sam" } },
            { name: RedirectToOnboarding.name, args: undefined },
          ],
        });
      }),
  );

  it.effect("stops reminders for a signed-in visitor who reloads the login page the link led to", () =>
    withBlock(application, (app) => {
      const init_ = app.init({ maybeActor: Option.some(sam) }, url("https://app.test/login?stop-reminders="));

      expect(commandsOf(init_.commands)).toStrictEqual([
        { name: "LoggedIn/onboardingModel/StartOnboarding", args: { userId: "u-sam" } },
        { name: "LoggedIn/onboardingModel/StopReminders", args: { userId: "u-sam" } },
        { name: RedirectToOnboarding.name, args: undefined },
      ]);
    }),
  );

  it.effect("keeps the stop through the redirect of a signed-out visitor to the login page", () =>
    withBlock(application, (app) => {
      const init_ = app.init({ maybeActor: Option.none() }, url("https://app.test/onboarding?stop-reminders"));

      expect({
        route: init_.model.route,
        loginStopsReminders: Predicate.isTagged(init_.model, "LoggedOut") && init_.model.loginModel.stopReminders,
        commands: commandsOf(init_.commands),
      }).toStrictEqual({
        route: ApplicationRoute.Login({ stopReminders: true }),
        loginStopsReminders: true,
        commands: [{ name: RedirectToLogin.name, args: { stopReminders: true } }],
      });
    }),
  );

  it.effect("sends no stop for a signed-in visitor of /onboarding without the link", () =>
    withBlock(application, (app) => {
      const init_ = app.init({ maybeActor: Option.some(sam) }, url("https://app.test/onboarding"));

      expect(commandsOf(init_.commands)).toStrictEqual([
        { name: "LoggedIn/onboardingModel/StartOnboarding", args: { userId: "u-sam" } },
      ]);
    }),
  );
});
