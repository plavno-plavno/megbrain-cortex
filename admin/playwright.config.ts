import { defineConfig } from "@playwright/test";

// Смоук консоли без cortex: экран входа. Сценарии с cortex — test/e2e/admin-console.e2e-spec.ts в корне cortex.
export default defineConfig({
  testDir: "e2e",
  use: { baseURL: "http://127.0.0.1:3299" },
  webServer: {
    command: "npx next start -p 3299 -H 127.0.0.1",
    url: "http://127.0.0.1:3299/",
    env: { CORTEX_URL: "http://127.0.0.1:9" },
    reuseExistingServer: false,
  },
});
