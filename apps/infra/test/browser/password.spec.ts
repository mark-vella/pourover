import * as Array from "effect/Array";
import * as String from "effect/String";

import { BROWSER_PASSWORD, BROWSER_RESET_TOKEN, SHOT, expect, heading, scan, signIn, test } from "./fixtures.ts";

for (const viewport of [
  { name: "390 px", width: 390, height: 844 },
  { name: "1440 px", width: 1440, height: 900 },
]) {
  test.describe(`at ${viewport.name}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test(
      "a client who forgot the password asks for a link, lands on the new-password form and is asked to sign in",
      { tag: SHOT },
      async ({ page, visitor, shoot }, testInfo) => {
        await page.goto("/login");
        await expect(heading(page, "Sign In")).toBeVisible();
        await shoot("password-login");

        await page.getByRole("button", { name: "Forgot your password?" }).click();
        await expect(heading(page, "Reset your password")).toBeVisible();
        await expect(page.getByLabel("Password")).toHaveCount(0);
        await page.getByLabel("Email").fill(visitor.email);
        await scan(page, testInfo, "reset request");
        await shoot("reset-request");

        await page.getByRole("button", { name: "Email me a reset link" }).click();
        await expect(page.getByRole("status")).toHaveText(
          `If ${visitor.email} has an account with a password, we sent it a link to choose a new one. The link works for 30 minutes.`,
        );
        await expect(page.getByLabel("Email")).toBeFocused();
        await shoot("reset-sent");

        // Every request the page sends from here on, with the Referer it carries.
        // Vite's dev server injects its client and an inline-script proxy above the page's own `<meta name="referrer">`,
        // so those two go out under the browser's default policy. A built page has the meta first (`vite build`).
        const referers: globalThis.Array<string> = [];

        page.on("request", (request) => {
          const { pathname, search } = new URL(request.url());
          const fromViteDevServer = String.startsWith("/@")(pathname) || String.includes("html-proxy")(search);

          if (!fromViteDevServer) {
            referers.push(request.headers()["referer"] ?? "");
          }
        });

        await page.goto(`/reset-password?token=${BROWSER_RESET_TOKEN}`);
        await expect(heading(page, "Choose a new password")).toBeVisible();
        // The page keeps the token and takes it out of the tab's address and history entry, so a reload or a copied URL
        // lacks it. The browser's history of visited addresses still keeps the full link (authentication guide section 13).
        await expect(page).toHaveURL(/\/reset-password$/u);
        await expect(page.getByLabel("Email")).toHaveCount(0);
        await page.getByLabel("New password").fill("a fresh browser password");
        await scan(page, testInfo, "new password");
        await shoot("reset-new-password");

        await page.getByRole("button", { name: "Set new password" }).click();
        await expect(heading(page, "Sign In")).toBeVisible();
        await expect(page).toHaveURL(/\/login$/u);
        // The page's `Referrer-Policy` is `strict-origin`, so no request names its address, before or after it is cleared.
        expect(referers).not.toHaveLength(0);
        expect(Array.filter(referers, String.includes(BROWSER_RESET_TOKEN))).toStrictEqual([]);
        await expect(page.getByRole("status")).toHaveText(
          "Your password is changed, and every device was signed out. Sign in with your new password.",
        );
        await expect(page.getByLabel("Email")).toBeFocused();
        await scan(page, testInfo, "password reset");
        await shoot("reset-done");

        await page.goto("/reset-password?token=SpentTokenFromAnOldMail0");
        await page.getByLabel("New password").fill("a fresh browser password");
        await page.getByRole("button", { name: "Set new password" }).click();
        await expect(heading(page, "Reset your password")).toBeVisible();
        await expect(page.getByRole("alert")).toHaveText(
          "That reset link has expired or was already used. Ask for a new one below.",
        );
        await shoot("reset-link-expired");

        await page.route("**/api/auth/request-password-reset", (route) =>
          route.fulfill({ status: 429, headers: { "retry-after": "60" }, json: { code: "TOO_MANY_REQUESTS" } }),
        );
        await page.getByLabel("Email").fill(visitor.email);
        await page.getByRole("button", { name: "Email me a reset link" }).click();
        await expect(page.getByRole("alert")).toHaveText(
          "Too many attempts from this network. Wait a minute, then try again.",
        );
        await shoot("reset-too-many");
      },
    );

    test(
      "a signed-in client changes the password on the account page, and a wrong current one is refused",
      { tag: SHOT },
      async ({ page, visitor, shoot }, testInfo) => {
        await signIn(page, visitor);
        await page.getByRole("link", { name: "Account" }).click();
        await expect(heading(page, "Your account")).toBeVisible();
        await expect(page.getByRole("heading", { name: "Change password", level: 2 })).toBeVisible();

        const change = page.getByRole("button", { name: "Change password" });

        await expect(change).toBeDisabled();
        await scan(page, testInfo, "account");
        await shoot("account-password");

        await page.getByLabel("Current password").fill("not the password");
        await page.getByLabel("New password, at least 8 characters").fill("a fresh browser password");
        await change.click();
        await expect(page.getByRole("alert")).toHaveText("That current password is not right.");
        await expect(page.getByLabel("Current password")).toHaveValue("");
        await shoot("account-password-wrong");

        await page.getByLabel("Current password").fill(BROWSER_PASSWORD);
        await expect(change).toBeEnabled();
        await scan(page, testInfo, "account password typed");
        await change.click();
        await expect(page.getByRole("status")).toHaveText(
          "Your password is changed. Every other device was signed out.",
        );
        await expect(page.getByLabel("New password, at least 8 characters")).toHaveValue("");
        await expect(page.getByText(`Signed in as ${visitor.email}`)).toBeVisible();
        await scan(page, testInfo, "password changed");
        await shoot("account-password-changed");

        await page.route("**/api/auth/change-password", (route) => route.fulfill({ status: 503, body: "" }));
        await page.getByLabel("Current password").fill(BROWSER_PASSWORD);
        await page.getByLabel("New password, at least 8 characters").fill("a fresh browser password");
        await change.click();
        await expect(page.getByRole("alert")).toHaveText("We could not change your password. Try again in a moment.");
      },
    );
  });
}
