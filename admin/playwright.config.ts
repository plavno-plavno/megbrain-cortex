import { defineConfig } from "@playwright/test";

// Console smoke test without cortex: login screen. Scenarios with cortex are in test/e2e/admin-console.e2e-spec.ts at the cortex root.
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
