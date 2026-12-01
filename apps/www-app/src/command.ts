import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { load, pushUrl, replaceUrl } from "foldkit/navigation";

import { ApplicationBlock } from "./block.ts";
import { Message } from "./message.ts";
import { accountRouter, homeRouter, loginRouter, onboardingRouter, resetPasswordRouter } from "./route.ts";

export const NavigateInternal = ApplicationBlock.makeCommand("NavigateInternal", {
  args: { url: Schema.String },
  messages: [Message.CompletedNavigateInternal],
  handler: function* () {
    return ({ url }) => pushUrl(url).pipe(Effect.as(Message.CompletedNavigateInternal()));
  },
});

export const LoadExternal = ApplicationBlock.makeCommand("LoadExternal", {
  args: { href: Schema.String },
  messages: [Message.CompletedLoadExternal],
  handler: function* () {
    return ({ href }) => load(href).pipe(Effect.as(Message.CompletedLoadExternal()));
  },
});

export const RedirectToHome = ApplicationBlock.makeCommand("RedirectToHome", {
  messages: [Message.CompletedRedirectToHome],
  handler: function* () {
    return () => replaceUrl(homeRouter()).pipe(Effect.as(Message.CompletedRedirectToHome()));
  },
});

export const RedirectToLogin = ApplicationBlock.makeCommand("RedirectToLogin", {
  args: { stopReminders: Schema.Boolean },
  messages: [Message.CompletedRedirectToLogin],
  handler: function* () {
    return ({ stopReminders }) =>
      replaceUrl(loginRouter({ stopReminders })).pipe(Effect.as(Message.CompletedRedirectToLogin()));
  },
});

export const RedirectToOnboarding = ApplicationBlock.makeCommand("RedirectToOnboarding", {
  messages: [Message.CompletedRedirectToOnboarding],
  handler: function* () {
    return () =>
      replaceUrl(onboardingRouter({ stopReminders: false })).pipe(Effect.as(Message.CompletedRedirectToOnboarding()));
  },
});

export const RedirectToAccount = ApplicationBlock.makeCommand("RedirectToAccount", {
  messages: [Message.CompletedRedirectToAccount],
  handler: function* () {
    return () =>
      replaceUrl(accountRouter({ linkExpired: false })).pipe(Effect.as(Message.CompletedRedirectToAccount()));
  },
});

/** Replaces a reset link's address with the page's own, so the token leaves the address bar and the history. */
export const RedirectToResetPassword = ApplicationBlock.makeCommand("RedirectToResetPassword", {
  messages: [Message.CompletedRedirectToResetPassword],
  handler: function* () {
    return () =>
      replaceUrl(resetPasswordRouter({ token: Option.none() })).pipe(
        Effect.as(Message.CompletedRedirectToResetPassword()),
      );
  },
});
