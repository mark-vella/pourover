import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import { describe, expect, it } from "@effect/vitest";

import { redactResetToken } from "./domain/ResetToken.ts";
import {
  ApplicationRoute,
  carriesStopReminders,
  linkExpired,
  notFoundPath,
  readableHref,
  resetTokenOf,
  signedInRoute,
  stopRemindersSearch,
} from "./routes.ts";

const routeOf = (path: string) => Option.getOrThrow(ApplicationRoute.parse(path));

const printed = (path: string) => ApplicationRoute.print(routeOf(path));

const tokenOf = (path: string) => Option.map(resetTokenOf(routeOf(path)), Redacted.value);

describe("routes", () => {
  it("reads the mail's stop link, with or without a value, and its absence, and prints each back", () => {
    const paths = ["/onboarding?stop-reminders", "/login?stop-reminders=", "/onboarding", "/login?other=1"];

    expect({
      routes: Array.map(paths, routeOf),
      stops: Array.map(paths, (path) => carriesStopReminders(routeOf(path))),
      printed: Array.map(paths, printed),
    }).toStrictEqual({
      routes: [
        ApplicationRoute.Onboarding({ search: { "stop-reminders": [""] } }),
        ApplicationRoute.Login({ search: { "stop-reminders": [""] } }),
        ApplicationRoute.Onboarding(),
        ApplicationRoute.Login(),
      ],
      stops: [true, true, false, false],
      printed: ["/onboarding?stop-reminders=", "/login?stop-reminders=", "/onboarding", "/login"],
    });
  });

  it("prints the stop only when it is asked for", () => {
    expect([
      ApplicationRoute.Login.href({ search: stopRemindersSearch(true) }),
      ApplicationRoute.Login.href({ search: stopRemindersSearch(false) }),
      ApplicationRoute.Onboarding.href({ search: stopRemindersSearch(false) }),
    ]).toStrictEqual(["/login?stop-reminders=", "/login", "/onboarding"]);
  });

  it("reads and prints the account address, and reads Better Auth's expired or used sign-in link error on it", () => {
    const paths = ["/account", "/account?error=INVALID_TOKEN", "/account?error=failed_to_create_session"];

    expect({
      linkExpired: Array.map(paths, (path) => linkExpired(routeOf(path))),
      printed: Array.map(paths, printed),
      paths: [ApplicationRoute.Account.href(), ApplicationRoute.Account.href({ search: { error: ["INVALID_TOKEN"] } })],
    }).toStrictEqual({
      linkExpired: [false, true, false],
      printed: paths,
      paths: ["/account", "/account?error=INVALID_TOKEN"],
    });
  });

  it("reads a reset link's token from its query, and prints the page back with or without one", () => {
    expect({
      tokens: [
        tokenOf("/reset-password?token=Rk8sWz4y"),
        tokenOf("/reset-password"),
        tokenOf("/reset-password?token="),
      ],
      printed: [
        printed("/reset-password?token=Rk8sWz4y"),
        printed("/reset-password?token="),
        printed("/reset-password"),
      ],
      paths: [
        ApplicationRoute.ResetPassword.href({ search: { token: [redactResetToken("Rk8sWz4y")] } }),
        ApplicationRoute.ResetPassword.href(),
      ],
    }).toStrictEqual({
      tokens: [Option.some("Rk8sWz4y"), Option.none(), Option.none()],
      printed: ["/reset-password?token=Rk8sWz4y", "/reset-password?token=", "/reset-password"],
      paths: ["/reset-password?token=Rk8sWz4y", "/reset-password"],
    });
  });

  it("keeps a reset link's token redacted in the route value", () => {
    const route = routeOf("/reset-password?token=Rk8sWz4y");
    const tokens = ApplicationRoute.guards.ResetPassword(route) ? (route.search.token ?? []) : [];

    expect({
      redacted: Array.map(tokens, Redacted.isRedacted),
      values: Array.map(tokens, Redacted.value),
    }).toStrictEqual({ redacted: [true], values: ["Rk8sWz4y"] });
  });

  it("reads a plus in a token as a space and an encoded plus as a plus, as the routes before Effect UI did, and prints it back", () => {
    expect({
      token: tokenOf("/reset-password?token=a+b%2Bc"),
      printed: printed("/reset-password?token=a+b%2Bc"),
    }).toStrictEqual({ token: Option.some("a b+c"), printed: "/reset-password?token=a+b%2Bc" });
  });

  it("reads the last value of a repeated key, as the routes before Effect UI did, and keeps every value in the address", () => {
    expect({
      tokens: [tokenOf("/reset-password?token=x&token=y"), tokenOf("/reset-password?token=&token=y")],
      stop: carriesStopReminders(routeOf("/login?stop-reminders=a&stop-reminders=b")),
      linkExpired: [
        linkExpired(routeOf("/account?error=x&error=INVALID_TOKEN")),
        linkExpired(routeOf("/account?error=INVALID_TOKEN&error=x")),
      ],
      printed: printed("/reset-password?token=x&token=y"),
      dropped: Option.map(ApplicationRoute.resolve("/reset-password?token=x&token=y"), ({ invalid }) => invalid),
    }).toStrictEqual({
      tokens: [Option.some("y"), Option.some("y")],
      stop: true,
      linkExpired: [true, false],
      printed: "/reset-password?token=x&token=y",
      dropped: Option.some([]),
    });
  });

  it("reads an address with a trailing slash as the route without it, which the Router writes back without the slash", () => {
    const resolved = Array.map(["/onboarding/", "/login/?stop-reminders", "/reset-password/?token=Rk8sWz4y"], (path) =>
      Option.map(ApplicationRoute.resolve(path), ({ route, redirected }) => ({
        printed: ApplicationRoute.print(route),
        redirected,
      })),
    );

    expect(resolved).toStrictEqual([
      Option.some({ printed: "/onboarding", redirected: true }),
      Option.some({ printed: "/login?stop-reminders=", redirected: true }),
      Option.some({ printed: "/reset-password?token=Rk8sWz4y", redirected: true }),
    ]);
  });

  it("holds a signed-in page where the landing sends a signed-in visitor: home and login on onboarding, a reset link on the account page", () => {
    const paths = [
      "/",
      "/login",
      "/login?stop-reminders",
      "/onboarding",
      "/onboarding?stop-reminders",
      "/account",
      "/account?error=INVALID_TOKEN",
      "/reset-password",
      "/reset-password?token=Rk8sWz4y",
      "/missing",
    ];

    const held = Array.map(paths, (path) => signedInRoute(routeOf(path)));

    expect({
      printed: Array.map(held, ApplicationRoute.print),
      stops: Array.map(held, carriesStopReminders),
      linkExpired: Array.map(held, linkExpired),
    }).toStrictEqual({
      printed: [
        "/onboarding",
        "/onboarding",
        "/onboarding?stop-reminders=",
        "/onboarding",
        "/onboarding?stop-reminders=",
        "/account",
        "/account?error=INVALID_TOKEN",
        "/account",
        "/account",
        "/missing",
      ],
      stops: [false, false, true, false, true, false, false, false, false, false],
      linkExpired: [false, false, false, false, false, false, true, false, false, false],
    });
  });

  it("names a missing page's path with its leading slash", () => {
    const route = routeOf("/missing");

    expect(ApplicationRoute.guards.NotFound(route) ? notFoundPath(route) : route._tag).toBe("/missing");
  });
});

// The routes read these as the routes before Effect UI did; the snapshot of Effect UI the app ran on before `effect/ui`
// read each as a missing page.
describe("addresses effect/ui reads as the routes before Effect UI did", () => {
  it("reads a search value with broken percent-encoding as absent and names its key, which the Router drops from the address; a broken key is ignored", () => {
    const resolved = Array.map(
      ["/reset-password?token=%zz", "/login?stop-reminders=%zz", "/login?%zz=1", "/account?error=%zz&error=x"],
      (path) =>
        Option.map(ApplicationRoute.resolve(path), ({ route, invalid }) => ({
          printed: ApplicationRoute.print(route),
          invalid,
        })),
    );

    expect(resolved).toStrictEqual([
      Option.some({ printed: "/reset-password", invalid: ["token"] }),
      Option.some({ printed: "/login", invalid: ["stop-reminders"] }),
      Option.some({ printed: "/login", invalid: [] }),
      Option.some({ printed: "/account", invalid: ["error"] }),
    ]);
  });

  it("reads a doubled leading slash as the route after it", () => {
    expect(printed("//login")).toBe("/login");
  });
});

// Measured against the routes before Effect UI (`route.ts` at `a12a53341a`) on 2026-12-01; each is reported for the owner to accept or refuse.
describe("addresses the routes before Effect UI read differently", () => {
  const notFound = (path: string) => {
    const route = routeOf(path);

    return ApplicationRoute.guards.NotFound(route) ? notFoundPath(route) : route._tag;
  };

  it("prints an empty token back with its key, where the routes before Effect UI printed the page without it", () => {
    expect(printed("/reset-password?token=")).toBe("/reset-password?token=");
  });

  it("names a missing page's path decoded and without its trailing slash, where the routes before Effect UI named it as written", () => {
    expect([notFound("/%E2%9C%93"), notFound("/a%2Fb"), notFound("/missing/deep/")]).toStrictEqual([
      "/✓",
      "/a/b",
      "/missing/deep",
    ]);
  });
});

// The snapshot of Effect UI the app ran on before `effect/ui` read no route from an address whose path does not decode,
// and its Router died on one at start-up, so the app makes the address readable before the Router reads it (`router.ts`).
describe("addresses whose path does not decode", () => {
  const paths = ["/%zz", "/login/%zz", "/reset-password/%zz?token=Rk8sWz4y"];

  it("reads each as written as a missing page that names its path as written, without its search", () => {
    const named = Array.map(paths, (path) =>
      Option.map(ApplicationRoute.resolve(path), ({ route }) => ({
        path: ApplicationRoute.guards.NotFound(route) ? notFoundPath(route) : route._tag,
        printed: ApplicationRoute.print(route),
      })),
    );

    expect(named).toStrictEqual([
      Option.some({ path: "/%zz", printed: "/%25zz" }),
      Option.some({ path: "/login/%zz", printed: "/login/%25zz" }),
      Option.some({ path: "/reset-password/%zz", printed: "/reset-password/%25zz" }),
    ]);
  });

  it("reads each, once made readable, as a missing page that names its path as written, as the routes before Effect UI did", () => {
    const named = Array.map(paths, (path) => {
      const route = routeOf(readableHref(path));

      return ApplicationRoute.guards.NotFound(route) ? notFoundPath(route) : route._tag;
    });

    expect(named).toStrictEqual(["/%zz", "/login/%zz", "/reset-password/%zz"]);
  });

  it("leaves an address whose path decodes as it is, search and hash included", () => {
    const readable = ["/", "/login?stop-reminders", "/reset-password?token=%zz", "/a%2Fb#%zz", "/missing/deep/"];

    expect(Array.map(readable, readableHref)).toStrictEqual(readable);
  });
});
