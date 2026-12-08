import { expect, test } from "@playwright/test";

test("без сессии — экран входа в стиле клиента", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("login-button")).toBeVisible();
  await expect(page.locator("html")).toHaveClass(/dark/);
});
