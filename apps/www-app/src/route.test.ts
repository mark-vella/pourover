import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Url from "foldkit/url";

import { describe, expect, it } from "@effect/vitest";

import { redactResetToken } from "./domain/ResetToken.ts";
import { signedInLanding, signedOutLanding } from "./Landing.ts";
import {
  ApplicationRoute,
  accountRouter,
  loginRouter,
  onboardingRouter,
  resetPasswordRouter,
  urlToApplicationRoute,
} from "./route.ts";

const routeOf = (href: string) => Url.fromString(href).pipe(Option.getOrThrow, urlToApplicationRoute);

describe("routes", () => {
  it("reads the mail's stop link, with or without a value, and its absence", () => {
    expect([
      routeOf("https://app.test/onboarding?stop-reminders"),
      routeOf("https://app.test/login?stop-reminders="),
      routeOf("https://app.test/onboarding"),
      routeOf("https://app.test/login?other=1"),
    ]).toStrictEqual([
      ApplicationRoute.Onboarding({ stopReminders: true }),
      ApplicationRoute.Login({ stopReminders: true }),
      ApplicationRoute.Onboarding({ stopReminders: false }),
      ApplicationRoute.Login({ stopReminders: false }),
    ]);
  });

  it("prints the stop only when it is asked for", () => {
    expect([
      loginRouter({ stopReminders: true }),
      loginRouter({ stopReminders: false }),
      onboardingRouter({ stopReminders: false }),
    ]).toStrictEqual(["/login?stop-reminders=", "/login", "/onboarding"]);
  });

  it("reads and prints the account address, and reads Better Auth's expired or used sign-in link error on it", () => {
    expect({
      routes: [
        routeOf("https://app.test/account"),
        routeOf("https://app.test/account?error=INVALID_TOKEN"),
        routeOf("https://app.test/account?error=failed_to_create_session"),
      ],
      paths: [accountRouter({ linkExpired: false }), accountRouter({ linkExpired: true })],
    }).toStrictEqual({
      routes: [
        ApplicationRoute.Account({ linkExpired: false }),
        ApplicationRoute.Account({ linkExpired: true }),
        ApplicationRoute.Account({ linkExpired: false }),
      ],
      paths: ["/account", "/account?error=INVALID_TOKEN"],
    });
  });

  it("reads a reset link's token from its query, and prints the page back with or without one", () => {
    const tokenOf = (route: typeof ApplicationRoute.Type) =>
      ApplicationRoute.guards.ResetPassword(route) ? Option.map(route.token, Redacted.value) : "another route";

    expect({
      tokens: [
        tokenOf(routeOf("https://app.test/reset-password?token=Rk8sWz4y")),
        tokenOf(routeOf("https://app.test/reset-password")),
        tokenOf(routeOf("https://app.test/reset-password?token=")),
      ],
      paths: [
        resetPasswordRouter({ token: Option.some(redactResetToken("Rk8sWz4y")) }),
        resetPasswordRouter({ token: Option.none() }),
      ],
    }).toStrictEqual({
      tokens: [Option.some("Rk8sWz4y"), Option.none(), Option.none()],
      paths: ["/reset-password?token=Rk8sWz4y", "/reset-password"],
    });
  });

  it("keeps a reset link's token in the route and clears it from the address, signed out", () => {
    const landed = ApplicationRoute.ResetPassword({ token: Option.some(redactResetToken("Rk8sWz4y")) });
    const cleared = ApplicationRoute.ResetPassword({ token: Option.none() });

    expect({
      landed: {
        route: signedOutLanding(landed).route,
        redirect: Option.map(signedOutLanding(landed).redirect, ({ name }) => name),
      },
      cleared: {
        route: signedOutLanding(cleared).route,
        redirect: Option.map(signedOutLanding(cleared).redirect, ({ name }) => name),
      },
    }).toStrictEqual({
      landed: { route: landed, redirect: Option.some("Application/RedirectToResetPassword") },
      cleared: { route: cleared, redirect: Option.none() },
    });
  });

  it("sends a signed-in client who opens a reset link to the account page instead", () => {
    const landed = ApplicationRoute.ResetPassword({ token: Option.some(redactResetToken("Rk8sWz4y")) });

    expect({
      signedIn: signedInLanding(landed).route,
      redirect: Option.map(signedInLanding(landed).redirect, ({ name }) => name),
    }).toStrictEqual({
      signedIn: ApplicationRoute.Account({ linkExpired: false }),
      redirect: Option.some("Application/RedirectToAccount"),
    });
  });
});
