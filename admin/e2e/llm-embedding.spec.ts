import { expect, test } from "@playwright/test";

const PRESETS = [
  {
    id: "openai",
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    requiresKey: true,
    models: [
      { id: "text-embedding-3-small", label: "text-embedding-3-small (1536)", defaultDimensions: 1536 },
      { id: "text-embedding-3-large", label: "text-embedding-3-large (3072)", defaultDimensions: 3072 },
    ],
  },
  {
    id: "voyage",
    label: "Voyage AI",
    baseUrl: "https://api.voyageai.com/v1",
    requiresKey: true,
    models: [{ id: "voyage-3-large", label: "voyage-3-large (1024)", defaultDimensions: 1024 }],
  },
];

test("llm-embedding: настройка пресета, probe, сохранение и Confirm при смене модели", async ({ page }) => {
  let state = {
    enabled: false,
    mode: "preset",
    preset: "openai",
    baseUrl: "https://api.openai.com/v1",
    model: "text-embedding-3-small",
    dimensions: 1536,
    batchSize: 32,
    generation: 0,
    hasKey: false,
    presets: PRESETS,
  };

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const method = route.request().method();

    if (path === "/api/me/access") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          user: { id: "user:1", email: "admin@acme.local", name: "Admin User", language: "ru" },
          roles: ["superuser"],
          permissions: ["admin:settings:read", "admin:settings:edit"],
        }),
      });
    }
    if (path === "/api/admin/settings/llm") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          items: [],
          defaults: {
            deepseek: "https://api.deepseek.com/v1",
            openai: "https://api.openai.com/v1",
            anthropic: "https://api.anthropic.com/v1",
            "openai-compatible": null,
          },
        }),
      });
    }
    if (path === "/api/admin/settings/llm/engines") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ defaultEngine: "megabrain", overrides: {} }),
      });
    }
    if (path === "/api/admin/settings/llm/harness") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ model: null, source: null }),
      });
    }
    if (path === "/api/admin/settings/llm/embedding/probe" && method === "POST") {
      const body = route.request().postDataJSON() as { model?: string };
      const dims = body.model?.includes("large") ? 3072 : 1536;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, dimensions: dims, latencyMs: 42 }),
      });
    }
    if (path === "/api/admin/settings/llm/reranker") {
      return route.fulfill({ json: { enabled: false, hasKey: false, topN: 25, presets: [] } });
    }
    if (path === "/api/admin/settings/llm/embedding") {
      if (method === "GET") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state) });
      }
      if (method === "PUT") {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        const changed = Boolean(body.enabled) && (state.generation === 0 || state.model !== body.model || state.dimensions !== body.dimensions);
        state = {
          ...state,
          enabled: Boolean(body.enabled),
          mode: String(body.mode ?? state.mode),
          preset: String(body.preset ?? state.preset),
          model: String(body.model ?? state.model),
          dimensions: Number(body.dimensions ?? state.dimensions),
          batchSize: Number(body.batchSize ?? state.batchSize),
          hasKey: Boolean(body.apiKey) || state.hasKey,
          generation: changed ? state.generation + 1 : state.generation,
        };
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state) });
      }
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({}) });
  });

  await page.goto("/settings/llm");
  await expect(page.getByTestId("llm-embedding")).toBeVisible();

  // 1. Enable embedding, enter API key, run probe -> shows dimensions & latency
  await page.getByTestId("embedding-enabled").click({ force: true });
  await page.getByTestId("embedding-api-key").fill("sk-e2e-token");
  await page.getByTestId("embedding-probe").click();
  await expect(page.getByTestId("embedding-probe-ok")).toContainText("1536");

  // 2. First save -> generation 1 without Confirm dialog
  await page.getByTestId("embedding-save").click();
  await expect(page.getByTestId("embedding-status")).toContainText("v1");
  await expect(page.getByTestId("embedding-has-key")).toBeVisible();

  // 3. Switch dimensions to 3072 -> Save opens <Confirm> reindex dialog, confirming saves generation 2
  await page.getByTestId("embedding-dimensions").fill("3072");
  await page.getByTestId("embedding-save").click();
  await expect(page.getByTestId("confirm")).toBeVisible();
  await page.getByTestId("confirm-ok").click();
  await expect(page.getByTestId("embedding-status")).toContainText("v2");
});

test("llm-embedding: read-only режим без admin:settings:edit скрывает кнопки редактирования", async ({ page }) => {
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/me/access") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          user: { id: "user:2", email: "viewer@acme.local", name: "Viewer", language: "ru" },
          roles: ["auditor"],
          permissions: ["admin:settings:read"],
        }),
      });
    }
    if (path === "/api/admin/settings/llm") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [], defaults: {} }) });
    }
    if (path === "/api/admin/settings/llm/engines") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ defaultEngine: "megabrain", overrides: {} }) });
    }
    if (path === "/api/admin/settings/llm/harness") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ model: null, source: null }) });
    }
    if (path === "/api/admin/settings/llm/reranker") {
      return route.fulfill({ json: { enabled: false, hasKey: false, topN: 25, presets: [] } });
    }
    if (path === "/api/admin/settings/llm/embedding") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          enabled: true,
          mode: "preset",
          preset: "openai",
          baseUrl: "https://api.openai.com/v1",
          model: "text-embedding-3-small",
          dimensions: 1536,
          batchSize: 32,
          generation: 1,
          hasKey: true,
          presets: PRESETS,
        }),
      });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({}) });
  });

  await page.goto("/settings/llm");
  await expect(page.getByTestId("llm-embedding")).toBeVisible();
  await expect(page.getByTestId("embedding-has-key")).toBeVisible();
  await expect(page.getByTestId("embedding-probe")).toHaveCount(0);
  await expect(page.getByTestId("embedding-save")).toHaveCount(0);
  await expect(page.getByTestId("embedding-api-key")).toHaveCount(0);
});
