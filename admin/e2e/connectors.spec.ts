import { expect, test, type Page } from "@playwright/test";

async function access(page: Page, permissions: string[]) {
  await page.route("**/api/me/settings", (route) => route.fulfill({ json: { language: "ru", languages: ["ru"], rtl: [] } }));
  await page.route("**/api/me/access", (route) => route.fulfill({
    json: {
      user: { id: "user:7", email: "admin@acme.local", name: "Operator", language: "ru" },
      roles: [],
      permissions,
    },
  }));
}

test("Connectors раскрывает Telegram и сохраняет активный пункт после перезагрузки", async ({ page }) => {
  await access(page, ["admin:connectors:manage"]);
  await page.route("**/api/admin/connectors", (route) => route.fulfill({
    json: {
      locked: true,
      policy: { account: false, bot: false, allowAccountSharing: false, externalModels: false, historyDays: 0 },
      sources: [],
    },
  }));
  await page.goto("/settings/language");
  const group = page.getByTestId("nav-connectors");
  const telegram = page.getByTestId("nav-group-connectors").getByTestId("nav-connectors-telegram");
  await expect(group).toHaveAccessibleName("Connectors");
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await group.click();
  await expect(telegram).toHaveAccessibleName("Telegram");
  await telegram.click();
  await expect(page).toHaveURL(/\/connectors\/telegram$/);
  await expect(telegram).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("nav-settings-language")).not.toHaveAttribute("aria-current", "page");
  await page.reload();
  await expect(group).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator('input[name="account"]')).toBeDisabled();
  await page.goto("/connectors");
  await expect(telegram).toHaveAttribute("aria-current", "page");
  await expect(page.locator('input[name="bot"]')).toBeDisabled();
});

test("без права управления скрыты и Telegram, и пустая группа Connectors", async ({ page }) => {
  await access(page, ["admin:settings:read"]);
  await page.goto("/connectors/telegram");
  await expect(page.getByTestId("nav-settings")).toBeVisible();
  await expect(page.getByTestId("nav-group-connectors")).toHaveCount(0);
  await expect(page.getByTestId("connectors")).toHaveCount(0);
});
