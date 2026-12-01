import * as Array from "effect/Array";
import * as String from "effect/String";

import {
  BROWSER_PASSWORD,
  type Page,
  type Route,
  SHOT,
  expect,
  heading,
  isOnboardingApi,
  scan,
  signIn,
  test,
} from "./fixtures.ts";

const isDeleteAccount = (route: Route) =>
  route.request().method() === "POST" && String.includes('"tag":"DeleteAccount"')(route.request().postData() ?? "");

const commandIdsOf = (bodies: ReadonlyArray<string>) =>
  Array.flatMap(bodies, (body) =>
    Array.map([...String.matchAll(/"commandId":"([^"]+)"/gu)(body)], ([, commandId]) => commandId),
  );

const confirmationLabel = (email: string) => `To confirm, type your email address, ${email}`;

const deleteAccountBodies = (page: Page) => {
  const bodies: globalThis.Array<string> = [];

  page.on("request", (request) => {
    const body = request.postData() ?? "";

    if (request.method() === "POST" && String.includes('"tag":"DeleteAccount"')(body)) {
      bodies.push(body);
    }
  });

  return bodies;
};

for (const viewport of [
  { name: "390 px", width: 390, height: 844 },
  { name: "1440 px", width: 1440, height: 900 },
]) {
  test.describe(`at ${viewport.name}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test(
      "a client confirms, loses the reply and the session to the deletion, retries and lands on the notice",
      { tag: SHOT },
      async ({ page, visitor, shoot }, testInfo) => {
        const deletions: globalThis.Array<string> = [];

        page.on("request", (request) => {
          const body = request.postData() ?? "";

          if (request.method() === "POST" && String.includes('"tag":"DeleteAccount"')(body)) {
            deletions.push(body);
          }
        });

        await signIn(page, visitor);
        await page.getByRole("link", { name: "Account" }).click();
        await expect(heading(page, "Your account")).toBeVisible();
        await expect(page).toHaveURL(/\/account$/u);
        await expect(page.getByText(`Signed in as ${visitor.email}`)).toBeVisible();

        const deleteButton = page.getByRole("button", { name: "Delete my account" });

        await expect(deleteButton).toBeDisabled();
        await scan(page, testInfo, "account");
        await shoot("account");

        await page.getByLabel(confirmationLabel(visitor.email)).fill("delete");
        await expect(deleteButton).toBeDisabled();
        await page.getByLabel(confirmationLabel(visitor.email)).fill(String.toUpperCase(visitor.email));
        await expect(deleteButton).toBeEnabled();
        await scan(page, testInfo, "account confirmed");
        await shoot("account-confirmed");

        const loseReply = async (route: Route) => {
          if (!isDeleteAccount(route)) {
            return route.fallback();
          }

          await route.fetch();

          return route.fulfill({ status: 503 });
        };

        await page.route(isOnboardingApi, loseReply);
        await deleteButton.click();
        await expect(page.getByRole("alert")).toHaveText(
          "We could not confirm that your account was deleted. Try again in a moment.",
        );
        await page.unroute(isOnboardingApi, loseReply);
        await expect(deleteButton).toBeEnabled();
        await scan(page, testInfo, "account unconfirmed");
        await shoot("account-unconfirmed");

        await page.context().clearCookies();
        await deleteButton.click();
        await expect(page.getByRole("status").filter({ hasText: "Your account has been deleted." })).toBeVisible();
        await expect(page).toHaveURL(/\/$/u);
        await expect(page.getByRole("link", { name: "Account" })).toHaveCount(0);
        await scan(page, testInfo, "deleted notice");
        await shoot("deleted-notice");

        const [first, resent, ...others] = commandIdsOf(deletions);

        expect({ sends: deletions.length, sameId: first !== undefined && first === resent, others }).toStrictEqual({
          sends: 2,
          sameId: true,
          others: [],
        });

        await page.goto("/account");
        await expect(heading(page, "Sign In")).toBeVisible();
      },
    );
    test(
      "a client signed in long ago confirms it's you, by link or password, and the deletion goes out again under its id",
      { tag: SHOT },
      async ({ page, staleVisitor, shoot }, testInfo) => {
        const deletions = deleteAccountBodies(page);

        await signIn(page, staleVisitor);
        await page.getByRole("link", { name: "Account" }).click();
        await expect(page.getByText(`Signed in as ${staleVisitor.email}`)).toBeVisible();

        const deleteButton = page.getByRole("button", { name: "Delete my account" });

        await page.getByLabel(confirmationLabel(staleVisitor.email)).fill(staleVisitor.email);
        await expect(deleteButton).toBeEnabled();
        await scan(page, testInfo, "account typed");
        await shoot("account-typed");

        await deleteButton.click();
        await expect(page.getByRole("heading", { name: "Confirm it's you" })).toBeVisible();
        await expect(page.getByLabel("Password")).toBeFocused();
        await expect(deleteButton).toHaveCount(0);
        await scan(page, testInfo, "account confirm it's you");
        await shoot("account-confirm-you");

        await page.getByRole("button", { name: "Email me a sign-in link" }).click();
        await expect(page.getByRole("status")).toHaveText(
          `We sent a sign-in link to ${staleVisitor.email}. Open it within 5 minutes, on this device. It brings you back here.`,
        );
        await expect(page.getByRole("button", { name: "Send again" })).toBeDisabled();
        await scan(page, testInfo, "account confirm it's you, link sent");
        await shoot("account-confirm-you-link-sent");

        await page.getByLabel("Password").fill("not the password");
        await page.getByRole("button", { name: "Confirm with password" }).click();
        await expect(page.getByRole("alert")).toHaveText(
          "That password is not right. If you have no password, use the email link.",
        );
        await expect(page.getByLabel("Password")).toHaveValue("");
        await expect(page.getByLabel("Password")).toBeFocused();
        await scan(page, testInfo, "account wrong password");
        await shoot("account-wrong-password");

        await page.getByLabel("Password").fill(BROWSER_PASSWORD);
        await page.getByRole("button", { name: "Confirm with password" }).click();
        await expect(page.getByRole("status").filter({ hasText: "Your account has been deleted." })).toBeVisible();
        await expect(page).toHaveURL(/\/$/u);

        const [refused, resent, ...others] = commandIdsOf(deletions);

        expect({ sends: deletions.length, sameId: refused !== undefined && refused === resent, others }).toStrictEqual({
          sends: 2,
          sameId: true,
          others: [],
        });
      },
    );

    test(
      "a sign-in that does not renew the session says it took too long, and cancel returns to the delete form",
      { tag: SHOT },
      async ({ page, staleVisitor, shoot }, testInfo) => {
        const deletions = deleteAccountBodies(page);

        await signIn(page, staleVisitor);
        await page.goto("/account");
        await page.getByLabel(confirmationLabel(staleVisitor.email)).fill(staleVisitor.email);
        await page.getByRole("button", { name: "Delete my account" }).click();
        await expect(page.getByRole("heading", { name: "Confirm it's you" })).toBeVisible();

        await page.route("**/api/auth/sign-in/email", async (route) => {
          const response = await route.fetch();
          const { "set-cookie": _renewal, ...headers } = response.headers();

          await page.context().clearCookies({ name: "session-renewed" });
          await route.fulfill({ response, headers });
        });
        await page.getByLabel("Password").fill(BROWSER_PASSWORD);
        await page.getByRole("button", { name: "Confirm with password" }).click();
        await expect(page.getByRole("alert")).toHaveText("That took longer than 10 minutes. Sign in again to confirm.");
        await expect(page.getByRole("heading", { name: "Confirm it's you" })).toBeVisible();
        await expect(page.getByLabel("Password")).toBeFocused();
        await scan(page, testInfo, "account took too long");
        await shoot("account-took-too-long");

        await page.getByRole("button", { name: "Cancel" }).click();
        await expect(page.getByRole("heading", { name: "Delete my account" })).toBeVisible();
        await expect(page.getByLabel(confirmationLabel(staleVisitor.email))).toHaveValue("");
        await expect(page.getByRole("button", { name: "Delete my account" })).toBeDisabled();

        const [refused, resent, ...others] = commandIdsOf(deletions);

        expect({ sends: deletions.length, sameId: refused !== undefined && refused === resent, others }).toStrictEqual({
          sends: 2,
          sameId: true,
          others: [],
        });
      },
    );

    test(
      "an expired or used sign-in link lands on the account page, says so and clears the address",
      { tag: SHOT },
      async ({ page, staleVisitor, shoot }, testInfo) => {
        await signIn(page, staleVisitor);
        await page.goto("/account?error=INVALID_TOKEN");
        await expect(page.getByRole("alert")).toHaveText(
          "That sign-in link has expired or was already used. To delete your account, type your email address again.",
        );
        await expect(page).toHaveURL(/\/account$/u);
        await expect(page.getByText(`Signed in as ${staleVisitor.email}`)).toBeVisible();
        await scan(page, testInfo, "account link expired");
        await shoot("account-link-expired");
      },
    );

    test(
      "an onboarding tab open while the account is deleted in another tab leaves for the deleted notice",
      { tag: SHOT },
      async ({ page, visitor, shoot }, testInfo) => {
        await signIn(page, visitor);

        const accountTab = await page.context().newPage();

        await accountTab.setViewportSize({ width: viewport.width, height: viewport.height });
        await accountTab.goto("/account");
        await accountTab.getByLabel(confirmationLabel(visitor.email)).fill(visitor.email);
        await accountTab.getByRole("button", { name: "Delete my account" }).click();
        await expect(
          accountTab.getByRole("status").filter({ hasText: "Your account has been deleted." }),
        ).toBeVisible();

        await expect(page.getByRole("status").filter({ hasText: "Your account has been deleted." })).toBeVisible();
        await expect(page).toHaveURL(/\/$/u);
        await expect(page.getByText("Your account stays", { exact: false })).toHaveCount(0);
        await scan(page, testInfo, "onboarding deleted notice");
        await shoot("onboarding-deleted-notice");
        await accountTab.close();
      },
    );

    test("an onboarding tab watching when the deletion ends the session still shows the deleted notice", async ({
      page,
      visitor,
    }) => {
      await signIn(page, visitor);

      const accountTab = await page.context().newPage();

      await accountTab.setViewportSize({ width: viewport.width, height: viewport.height });
      await accountTab.route(isOnboardingApi, async (route) => {
        if (!isDeleteAccount(route)) {
          await route.fallback();

          return;
        }

        const response = await route.fetch();

        await page.context().clearCookies();
        await route.fulfill({ response });
      });
      await accountTab.goto("/account");
      await accountTab.getByLabel(confirmationLabel(visitor.email)).fill(visitor.email);
      await accountTab.getByRole("button", { name: "Delete my account" }).click();

      await expect(page.getByRole("status").filter({ hasText: "Your account has been deleted." })).toBeVisible();
      await expect(page).toHaveURL(/\/$/u);
      await expect(accountTab.getByRole("status").filter({ hasText: "Your account has been deleted." })).toBeVisible();
      await accountTab.unrouteAll({ behavior: "wait" });
      await accountTab.close();
    });
  });
}
