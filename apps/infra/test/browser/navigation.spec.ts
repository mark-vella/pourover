import { expect, heading, openLiveReads, saveProfile, signIn, test } from "./fixtures.ts";

test("a reload of a deep link shows the saved step, with focus on its heading", async ({ page, visitor }) => {
  await signIn(page, visitor);
  await saveProfile(page, "Grace");
  await expect(page.getByRole("button", { name: "I accept the terms" })).toBeEnabled();

  await page.reload();

  await expect(page).toHaveURL(/\/onboarding$/u);
  await expect(heading(page, "Accept the terms")).toBeFocused();
});

test("back leaves the onboarding page and closes its live read; forward returns and opens a new one", async ({
  page,
  visitor,
}) => {
  await signIn(page, visitor);
  await page.goto("/elsewhere");
  await expect(heading(page, "404 - Page Not Found")).toBeVisible();

  const onThisDocument = visitor.liveReads.length;

  await page.getByRole("link", { name: "Go to onboarding" }).click();
  await expect(heading(page, "Tell us about you")).toBeFocused();
  await expect.poll(() => openLiveReads(visitor, onThisDocument)).toBe(1);

  await page.goBack();
  await expect(page).toHaveURL(/\/elsewhere$/u);
  await expect(heading(page, "404 - Page Not Found")).toBeVisible();
  await expect.poll(() => openLiveReads(visitor, onThisDocument)).toBe(0);

  await page.goForward();
  await expect(page).toHaveURL(/\/onboarding$/u);
  await expect(heading(page, "Tell us about you")).toBeVisible();
  await expect.poll(() => openLiveReads(visitor, onThisDocument)).toBe(1);
  expect(visitor.liveReads.length - onThisDocument).toBe(2);
});

test("signing out closes the live read and returns home", async ({ page, visitor }) => {
  await signIn(page, visitor);
  await expect.poll(() => openLiveReads(visitor)).toBe(1);

  await page.getByRole("button", { name: "Sign Out" }).click();

  await expect(heading(page, "Welcome to Pourover")).toBeVisible();
  await expect.poll(() => openLiveReads(visitor)).toBe(0);

  await page.goto("/onboarding");
  await expect(heading(page, "Sign In")).toBeVisible();
});
