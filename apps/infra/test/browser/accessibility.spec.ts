import { BROWSER_PASSWORD } from "../local/www-app/BrowserUsers.ts";
import {
  CASE_EXPIRY_TIMEOUT,
  type Page,
  SHOT,
  expect,
  heading,
  holdOnboarding,
  openExpiredCase,
  saveProfile,
  scan,
  signIn,
  submitSignIn,
  test,
} from "./fixtures.ts";

const LOADING_TEXT = "Loading your onboarding...";

const loadingNotice = (page: Page) =>
  page.getByText(LOADING_TEXT, { exact: true }).and(page.locator(":not(#onboarding-announcer)"));

for (const viewport of [
  { name: "390 px", width: 390, height: 844 },
  { name: "1440 px", width: 1440, height: 900 },
]) {
  test.describe(`at ${viewport.name}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test(
      "every onboarding screen has no serious or critical axe violations",
      { tag: SHOT },
      async ({ page, slowVisitor, shoot }, testInfo) => {
        const onboarding = await holdOnboarding(page);

        await page.goto("/login");
        await expect(heading(page, "Sign In")).toBeVisible();
        await scan(page, testInfo, "login");
        await shoot("login");

        await page.getByLabel("Email").fill(slowVisitor.email);
        await page.getByLabel("Password").fill("not-the-password");
        await page.getByRole("button", { name: "Sign In" }).click();
        await expect(page.getByRole("alert")).toBeVisible();
        await scan(page, testInfo, "login refused");
        await shoot("login-refused");

        await page.getByLabel("Password").fill(BROWSER_PASSWORD);
        await page.getByRole("button", { name: "Sign In" }).click();
        await expect(loadingNotice(page)).toBeVisible();
        await scan(page, testInfo, "loading");
        await shoot("loading");

        onboarding.release();
        await expect(heading(page, "Tell us about you")).toBeFocused();
        await scan(page, testInfo, "profile");
        await shoot("profile");

        await saveProfile(page, "Lin");
        await expect(page.getByRole("button", { name: "I accept the terms" })).toBeEnabled();
        await scan(page, testInfo, "terms");
        await shoot("terms");

        await page.getByRole("button", { name: "I accept the terms" }).click();
        await expect(page.getByRole("button", { name: "Finish onboarding" })).toBeEnabled();
        await scan(page, testInfo, "submit");
        await shoot("submit");

        await page.getByRole("button", { name: "Finish onboarding" }).click();
        await expect(heading(page, "Finishing your account")).toBeFocused();
        await scan(page, testInfo, "finishing");
        await shoot("finishing");

        await expect(heading(page, "Welcome, Lin!")).toBeFocused({ timeout: 15_000 });
        await scan(page, testInfo, "completed");
        await shoot("completed");
      },
    );

    test(
      "an account that cannot be set up has no serious or critical axe violations on its notice",
      { tag: SHOT },
      async ({ page, unwritableVisitor, shoot }, testInfo) => {
        await signIn(page, unwritableVisitor);
        await saveProfile(page, "Lin");
        await page.getByRole("button", { name: "I accept the terms" }).click();
        await page.getByRole("button", { name: "Finish onboarding" }).click();

        await expect(heading(page, "Your account setup needs attention")).toBeFocused();
        await scan(page, testInfo, "resolution required");
        await shoot("resolution-required");
      },
    );

    test(
      "an expired account case has no serious or critical axe violations on its notice",
      { tag: SHOT },
      async ({ page, unwritableVisitor, shoot }, testInfo) => {
        test.setTimeout(CASE_EXPIRY_TIMEOUT * 2);
        await openExpiredCase(page, unwritableVisitor);

        await scan(page, testInfo, "expired");
        await shoot("onboarding-expired");
      },
    );

    test(
      "a failed start has no serious or critical axe violations, focuses its heading, and retries through loading",
      { tag: SHOT },
      async ({ page, visitor, shoot }, testInfo) => {
        const onboarding = await holdOnboarding(page);

        await onboarding.failStarts();
        await submitSignIn(page, visitor);

        await expect(heading(page, "Something went wrong")).toBeFocused();
        await expect(page.getByRole("alert")).toHaveText("Onboarding is unavailable right now. Try again in a moment.");
        await scan(page, testInfo, "failed");
        await shoot("failed");

        await onboarding.passStarts();
        await page.getByRole("button", { name: "Try again" }).click();
        await expect(loadingNotice(page)).toBeVisible();
        await expect(page.locator("#onboarding-announcer")).toHaveText(LOADING_TEXT);

        onboarding.release();
        await expect(heading(page, "Tell us about you")).toBeFocused();
        await saveProfile(page, "Kit");
        await expect(heading(page, "Accept the terms")).toBeFocused();
      },
    );
  });
}
