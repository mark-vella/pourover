import { expect, test } from "@playwright/test";

test("the app's dev server has compiled the client", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Sign In" })).toBeVisible({ timeout: 120_000 });
});
