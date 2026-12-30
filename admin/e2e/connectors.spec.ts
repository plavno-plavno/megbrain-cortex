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

test("Mailgun показывает ограничения и отправляет письмо только после нажатия", async ({ page }) => {
  await access(page, ["admin:connectors:manage"]);
  const sent: unknown[] = [];
  await page.route("**/api/admin/connectors/mailgun", route => route.fulfill({
    json: { configured: true, region: "us", from: "tester@example.org", domain: "example.org", sandbox: true, system: false, approvals:true },
  }));
  await page.route("**/api/admin/connectors/mailgun/send", route => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ json: { accepted: true } });
  });
  await page.goto("/connectors/mailgun");
  await expect(page.getByTestId("nav-connectors-mailgun")).toHaveAttribute("aria-current","page");
  await expect(page.getByText(/Тестовый домен/)).toBeVisible();
  await expect(page.locator("input[name=approvals]")).toBeChecked();
  await expect(page.locator("input[name=key]")).toHaveValue("");
  await page.locator("input[name=to]").fill("test@example.org");
  await page.locator("input[name=subject]").fill("Test");
  await page.locator("textarea[name=text]").fill("Hello");
  expect(sent).toHaveLength(0);
  await page.getByRole("button",{name:"Отправить письмо"}).click();
  await expect(page.getByText(/принял письмо/)).toBeVisible();
  expect(sent).toEqual([{to:"test@example.org",subject:"Test",text:"Hello"}]);
});

test("Одобрение заявки Google в разделе пользователей",async({page})=>{
  await access(page,["admin:users:read","admin:users:update"]);
  await page.route(/\/api\/admin\/(roles|users)\?/,route=>route.fulfill({json:{data:[],total:0,page:1,limit:25}}));
  let approved=false;
  await page.route("**/api/admin/google-requests",route=>route.fulfill({json:{enabled:true,autoApproveDomain:"example.net",items:approved?[]:[{id:"a",email:"user@example.org",requestedAt:new Date().toISOString()}]}}));
  await page.route("**/api/admin/google-requests/a/approved",route=>{
    approved=true;
    return route.fulfill({json:{state:"approved",notification:"queued"}});
  });
  await page.goto("/users");
  const queue=page.getByTestId("google-requests");
  await expect(queue.getByText("user@example.org")).toBeVisible();
  await queue.getByRole("button",{name:"Одобрить"}).click();
  await expect(queue.getByText("Новых заявок нет")).toBeVisible();
  await expect(queue.getByText("@example.net")).toBeVisible();
  await expect(queue.getByText(/Mailgun принял письмо/)).toBeVisible();
  expect(approved).toBe(true);
});
