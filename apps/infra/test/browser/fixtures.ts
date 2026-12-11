/* oxlint-disable effecttsgo/crypto-random-uuid -- Playwright fixtures are async callbacks outside any Effect, where no SecureRandom is provided; each UUID only makes a fresh test visitor's address */
import * as Array from "effect/Array";
import * as Function from "effect/Function";
import * as Result from "effect/Result";
import * as String from "effect/String";

import { AxeBuilder } from "@axe-core/playwright";
import {
  type Page,
  type Route,
  type TestInfo,
  type WebSocket,
  type WebSocketRoute,
  test as base,
  expect,
} from "@playwright/test";

import * as BrowserUsers from "../local/www-app/BrowserUsers.ts";
import { SHOT, shotName } from "./shotName.ts";

const ONBOARDING_API_PATH = "/api/onboarding/client";

/** Returns whether `url` points to the client onboarding RPC/WebSocket endpoint. */
export const isOnboardingApi = (url: URL) =>
  url.pathname === ONBOARDING_API_PATH || url.pathname === `${ONBOARDING_API_PATH}/`;

type Visitor = Readonly<{
  email: string;
  liveReads: ReadonlyArray<WebSocket>;
}>;

const visitorOf = (page: Page, email: string): Visitor => {
  const liveReads: globalThis.Array<WebSocket> = [];

  page.on("websocket", (socket) => {
    if (isOnboardingApi(new URL(socket.url()))) {
      liveReads.push(socket);
    }
  });

  return { email, liveReads };
};

// The Effect UI DevTools overlay and its highlight box, which the dev server injects only outside Vitest: in `pnpm shots`
// and `dev:local`, not in `test:browser` (`apply` in `DevToolsVite.ts`). Not part of the app, so hidden from every
// screenshot and left out of every accessibility scan. Its launcher shows an entry count that its `aria-label` does not
// contain, which axe reports as `label-content-name-mismatch` where the overlay mounts. Whether that needs a logged
// entry first was not measured.
const devTools = ["[data-effect-ui-devtools]", "[data-effect-ui-devtools-highlight]"];

const withoutDevTools = `${Array.join(devTools, ", ")} { display: none !important; }`;

/** Writes a full-page screenshot of `page`, `<viewport width>-<screen>.png`, where `shotsDir` names. */
type Shoot = (screen: string, page?: Page) => Promise<void>;

/** Playwright test option controlling where `@shot` screenshots are written. */
export type ShotOptions = {
  /** Output directory for `@shot` captures; when undefined, captures land in Playwright's test output folder. */
  shotsDir: string | undefined;
};

type PolicyViolation = Readonly<{ directive: string; blocked: string; page: string }>;

// Page code, as text: the browser project's TypeScript has no DOM library to type it with. Each page counts the
// reports it has not yet handed to the test, so the fixture can wait for a report raised in a case's last moment.
const reportPolicyViolations = String.trim(
  String.stripMargin(`
  |window.pendingPolicyReports = 0;
  |document.addEventListener("securitypolicyviolation", (event) => {
  |  window.pendingPolicyReports += 1;
  |  void window
  |    .reportPolicyViolation({ directive: event.effectiveDirective, blocked: event.blockedURI, page: event.documentURI })
  |    .finally(() => { window.pendingPolicyReports -= 1; });
  |});
  `),
);

// A violation event is dispatched in a task of its own, after the action that caused it. Let the page run the tasks
// already queued, then wait until each report it dispatched has reached the test.
const settlePolicyReports = async (page: Page) => {
  await page.waitForLoadState("load");
  await page.evaluate("new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))");
  await page.waitForFunction("!(window.pendingPolicyReports > 0)");
};

/** Extended Playwright test fixture providing fresh visitor accounts, screenshot capture, and CSP violation checks. */
export const test = base.extend<
  {
    visitor: Visitor;
    slowVisitor: Visitor;
    unwritableVisitor: Visitor;
    staleVisitor: Visitor;
    shoot: Shoot;
    policyViolations: ReadonlyArray<PolicyViolation>;
  } & ShotOptions
>({
  shotsDir: [undefined, { option: true }],
  shoot: async ({ page, shotsDir }, use, testInfo) => {
    await use(async (screen, target = page) => {
      const width = target.viewportSize()?.width ?? 0;
      const name = Result.getOrThrowWith(shotName({ width, screen }), (reason) => new Error(reason));
      const path = shotsDir === undefined ? testInfo.outputPath(name) : `${shotsDir}/${name}`;

      await target.screenshot({ path, fullPage: true, style: withoutDevTools });
    });
  },
  policyViolations: [
    async ({ context }, use) => {
      const violations: globalThis.Array<PolicyViolation> = [];

      await context.exposeBinding("reportPolicyViolation", (_source, violation: PolicyViolation) => {
        violations.push(violation);
      });
      await context.addInitScript({ content: reportPolicyViolations });

      await use(violations);
      await Promise.all(Array.map(context.pages(), settlePolicyReports));

      expect(violations).toStrictEqual([]);
    },
    { auto: true },
  ],
  visitor: async ({ page }, use) => {
    await use(visitorOf(page, BrowserUsers.browserEmail(crypto.randomUUID())));
  },
  slowVisitor: async ({ page }, use) => {
    await use(visitorOf(page, BrowserUsers.slowBrowserEmail(crypto.randomUUID())));
  },
  unwritableVisitor: async ({ page }, use) => {
    await use(visitorOf(page, BrowserUsers.unwritableBrowserEmail(crypto.randomUUID())));
  },
  staleVisitor: async ({ page }, use) => {
    await use(visitorOf(page, BrowserUsers.staleBrowserEmail(crypto.randomUUID())));
  },
});

export { BROWSER_PASSWORD, BROWSER_RESET_TOKEN } from "../local/www-app/BrowserUsers.ts";

export { SHOT, expect, type Page, type Route };

/** Navigates to `/login` and submits the password sign-in form for `visitor`. */
export const submitSignIn = async (page: Page, visitor: Visitor) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill(visitor.email);
  await page.getByLabel("Password").fill(BrowserUsers.BROWSER_PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
};

/** Signs in `visitor` and waits until the initial onboarding profile heading is visible. */
export const signIn = async (page: Page, visitor: Visitor) => {
  await submitSignIn(page, visitor);
  await expect(page.getByRole("heading", { name: "Tell us about you" })).toBeVisible();
};

type Frame = string | Buffer;

type HeldLiveRead = {
  isOpen: boolean;
  readonly frames: globalThis.Array<Frame>;
  readonly deliver: (frame: Frame) => void;
};

type CloseOptions = NonNullable<Parameters<WebSocketRoute["close"]>[0]>;

const closing = (code: number | undefined, reason: string | undefined) => {
  const options: CloseOptions = {};

  if (code !== undefined) {
    options.code = code;
  }

  if (reason !== undefined) {
    options.reason = reason;
  }

  return options;
};

const holdsNothing = () => false;

const isExpiredCaseFrame = (frame: Frame) => Function.pipe(frame.toString(), String.includes('"_tag":"Expired"'));

/** Intercepts onboarding WebSocket frames and optionally fails POST starts until released. */
export const holdOnboarding = async (
  page: Page,
  options: { readonly after?: ((frame: Frame) => boolean) | undefined } = {},
) => {
  const { after } = options;
  let isHolding = after === undefined;
  let isReleased = false;
  const holdsAfter = after ?? holdsNothing;
  const liveReads: globalThis.Array<HeldLiveRead> = [];

  const receive = (liveRead: HeldLiveRead, frame: Frame) => {
    if (isHolding) {
      liveRead.frames.push(frame);

      return;
    }

    liveRead.deliver(frame);
    isHolding = !isReleased && holdsAfter(frame);
  };

  await page.routeWebSocket(isOnboardingApi, (pageSide) => {
    const serverSide = pageSide.connectToServer();
    const liveRead: HeldLiveRead = { isOpen: true, frames: [], deliver: (frame) => pageSide.send(frame) };

    liveReads.push(liveRead);
    serverSide.onMessage((frame) => receive(liveRead, frame));
    pageSide.onClose((code, reason) => {
      liveRead.isOpen = false;
      void serverSide.close(closing(code, reason));
    });
    serverSide.onClose((code, reason) => {
      liveRead.isOpen = false;
      void pageSide.close(closing(code, reason));
    });
  });

  const failStart = (route: Route) =>
    route.request().method() === "POST" ? route.fulfill({ status: 503 }) : route.fallback();

  return {
    release: () => {
      isHolding = false;
      isReleased = true;

      for (const liveRead of liveReads) {
        for (const frame of liveRead.frames.splice(0)) {
          if (liveRead.isOpen) {
            liveRead.deliver(frame);
          }
        }
      }
    },
    failStarts: () => page.route(isOnboardingApi, failStart),
    passStarts: () => page.unroute(isOnboardingApi, failStart),
  };
};

/** Fills the onboarding profile form with `displayName` and Malta (`MT`) and submits it. */
export const saveProfile = async (page: Page, displayName: string) => {
  await page.getByLabel("Display name").fill(displayName);
  await page.getByLabel("Country").selectOption("MT");
  await page.getByRole("button", { name: "Continue" }).click();
};

/** Locates a level-1 heading by its accessible name. */
export const heading = (page: Page, name: string) => page.getByRole("heading", { name, level: 1 });

/** Counts open onboarding live-read WebSockets tracked for `visitor` starting at index `from`. */
export const openLiveReads = (visitor: Visitor, from = 0) =>
  Array.filter(visitor.liveReads.slice(from), (socket) => !socket.isClosed()).length;

/** Timeout in milliseconds for an unwritable account case to expire in browser tests. */
export const CASE_EXPIRY_TIMEOUT = 60_000;

/** Walks `visitor` through submission and holds live-read frames once the account case expires. */
export const openExpiredCase = async (page: Page, visitor: Visitor) => {
  const onboarding = await holdOnboarding(page, { after: isExpiredCaseFrame });

  await signIn(page, visitor);
  await saveProfile(page, "Ada");
  await page.getByRole("button", { name: "I accept the terms" }).click();
  await page.getByRole("button", { name: "Finish onboarding" }).click();
  await expect(heading(page, "Your account setup needs attention")).toBeFocused();
  await expect(heading(page, "Your onboarding has expired")).toBeFocused({ timeout: CASE_EXPIRY_TIMEOUT });

  return onboarding;
};

const BLOCKING_IMPACTS = new Set(["serious", "critical"]);

/** Runs an axe accessibility scan on `page`, attaches the full report, and asserts zero serious or critical issues. */
export const scan = async (page: Page, testInfo: TestInfo, screen: string) => {
  await expect
    .poll(() => page.locator("body").evaluate((body) => body.getAnimations({ subtree: true }).length))
    .toBe(0);

  const results = await Array.reduce(devTools, new AxeBuilder({ page }), (builder, selector) =>
    builder.exclude(selector),
  ).analyze();

  await testInfo.attach(`axe ${screen}`, {
    // oxlint-disable-next-line effecttsgo/global-json -- the attachment is indented JSON for a person reading the Playwright report, so the output format is the point
    body: JSON.stringify(results.violations, null, 2),
    contentType: "application/json",
  });

  const blocking = Function.pipe(
    results.violations,
    Array.filter((violation) => BLOCKING_IMPACTS.has(violation.impact ?? "")),
    Array.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      targets: Array.map(violation.nodes, (node) =>
        Function.pipe(
          node.target,
          Array.map((selector) => globalThis.String(selector)),
          Array.join(" "),
        ),
      ),
    })),
  );

  expect.soft(blocking, `${screen} has serious or critical axe violations`).toStrictEqual([]);
};
