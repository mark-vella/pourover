import { BROWSER_PASSWORD } from "../local/www-app/BrowserUsers.ts";
import {
  CASE_EXPIRY_TIMEOUT,
  expect,
  heading,
  holdOnboarding,
  openExpiredCase,
  openLiveReads,
  saveProfile,
  signIn,
  submitSignIn,
  test,
} from "./fixtures.ts";

test("signs in and onboards by keyboard alone, with focus on each new screen's heading", async ({
  page,
  slowVisitor,
}) => {
  await page.goto("/login");
  await expect(heading(page, "Sign In")).toBeVisible();

  await expect(async () => {
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Email")).toBeFocused({ timeout: 100 });
  }).toPass({ intervals: [0], timeout: 5_000 });

  await page.keyboard.type(slowVisitor.email);
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Password")).toBeFocused();
  await page.keyboard.type(BROWSER_PASSWORD);
  await page.keyboard.press("Enter");

  await expect(heading(page, "Tell us about you")).toBeFocused();

  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Display name")).toBeFocused();
  await page.keyboard.type("Sam");
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Country")).toBeFocused();
  await page.keyboard.type("Malta");
  await expect(page.getByLabel("Country")).toHaveValue("MT");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Continue" })).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(heading(page, "Accept the terms")).toBeFocused();

  const accept = page.getByRole("button", { name: "I accept the terms" });

  await expect(accept).toBeEnabled();
  await page.keyboard.press("Tab");
  await expect(accept).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(heading(page, "Ready to go")).toBeFocused();

  const finish = page.getByRole("button", { name: "Finish onboarding" });

  await expect(finish).toBeEnabled();
  await page.keyboard.press("Tab");
  await expect(finish).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(heading(page, "Finishing your account")).toBeFocused();
  await expect(heading(page, "Welcome, Sam!")).toBeFocused({ timeout: 15_000 });
});

test("keeps one status region from loading through profile, finishing and completion, and updates its text", async ({
  page,
  slowVisitor,
}) => {
  const onboarding = await holdOnboarding(page);

  await submitSignIn(page, slowVisitor);

  const announcer = page.locator("#onboarding-announcer");

  await expect(announcer).toHaveText("Loading your onboarding...");
  await expect(announcer).toHaveRole("status");

  const node = await announcer.elementHandle();
  const isSameNode = () => announcer.evaluate((current, first) => current === first, node);

  onboarding.release();

  await expect(heading(page, "Tell us about you")).toBeFocused();
  await expect(announcer).toHaveText("");
  expect(await isSameNode()).toBe(true);

  await saveProfile(page, "Ada");
  await page.getByRole("button", { name: "I accept the terms" }).click();
  await page.getByRole("button", { name: "Finish onboarding" }).click();

  await expect(announcer).toHaveText("We are setting up your account. This takes a moment.");
  expect(await isSameNode()).toBe(true);

  await expect(announcer).toHaveText("Your onboarding is complete.", { timeout: 15_000 });
  expect(await isSameNode()).toBe(true);
});

test("an account that cannot be set up shows a lasting notice, focuses its heading and keeps watching", async ({
  page,
  unwritableVisitor,
}) => {
  await signIn(page, unwritableVisitor);
  await saveProfile(page, "Ada");
  await page.getByRole("button", { name: "I accept the terms" }).click();
  await page.getByRole("button", { name: "Finish onboarding" }).click();

  await expect(heading(page, "Your account setup needs attention")).toBeFocused();
  await expect(page.locator("#onboarding-announcer")).toHaveText(
    "Your onboarding is saved, but we could not finish setting up your account. It is on hold until the problem is resolved, and this page updates when it is.",
  );
  await expect(page.getByRole("button", { name: "Finish onboarding" })).toHaveCount(0);
  await expect.poll(() => openLiveReads(unwritableVisitor)).toBe(1);

  await page.reload();

  await expect(heading(page, "Your account setup needs attention")).toBeVisible();
});

test("an expired account case announces that its details are being removed, offers no step, and starts over with an empty form", async ({
  page,
  unwritableVisitor,
}) => {
  test.setTimeout(CASE_EXPIRY_TIMEOUT * 2);
  const onboarding = await openExpiredCase(page, unwritableVisitor);

  await expect(page.locator("#onboarding-announcer")).toHaveText(
    "We are removing the onboarding details you gave us, your display name and country. Your account stays. You can start onboarding again soon, and this page updates when you can.",
  );
  await expect(page.getByLabel("Display name")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Finish onboarding" })).toHaveCount(0);

  onboarding.release();

  await expect(heading(page, "Tell us about you")).toBeFocused();
  await expect(page.getByLabel("Display name")).toHaveValue("");
  await expect(page.locator("#onboarding-announcer")).toHaveText("");
});

test("a refused sign-in says why and returns focus to the email field", async ({ page, visitor }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill(visitor.email);
  await page.getByLabel("Password").fill("not-the-password");
  await page.getByLabel("Password").press("Enter");

  await expect(page.getByRole("alert")).toHaveText("Invalid email or password");
  await expect(heading(page, "Sign In")).toBeVisible();
  await expect(page.getByLabel("Email")).toBeFocused();
});
