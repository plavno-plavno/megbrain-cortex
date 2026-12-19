import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { brandKeys, ServerIcon } from "./mcp-wizard";
import { BRAND_ICONS, resolveBrandIcon } from "@/lib/brand-icons";

describe("McpWizard brand icons & fallbacks (Stage 2, Task 5.2)", () => {
  it("does not import simple-icons in mcp-wizard.tsx", () => {
    const src = readFileSync(resolve(__dirname, "mcp-wizard.tsx"), "utf8");
    expect(src).not.toContain("simple-icons");
  });

  it("resolves curated brand icons for official MCP vendors and aliases", () => {
    expect(Object.keys(BRAND_ICONS).length).toBeGreaterThanOrEqual(40);
    expect(resolveBrandIcon(["github"])).toEqual(BRAND_ICONS.github);
    expect(resolveBrandIcon(["getsentry"])).toEqual(BRAND_ICONS.sentry);
    expect(resolveBrandIcon(["notion"])).toEqual(BRAND_ICONS.notion);
    expect(resolveBrandIcon(["unknown-vendor"])).toBeNull();

    expect(
      brandKeys({
        official: true,
        name: "com.notion/mcp",
        url: "https://mcp.notion.com/mcp",
      }),
    ).toEqual(["notion", "notion"]);

    expect(
      brandKeys({
        official: false,
        name: "com.notion/unofficial",
        url: "https://mcp.notion.com/mcp",
      }),
    ).toEqual([]);
  });

  it("renders brand SVG tile for known official MCP server", () => {
    const html = renderToStaticMarkup(
      React.createElement(ServerIcon, {
        entry: {
          id: 10,
          name: "com.notion/mcp",
          title: "Notion",
          url: "https://mcp.notion.com/mcp",
          official: true,
          hasIcon: true,
        },
      }),
    );
    expect(html).toContain('data-icon="brand"');
    expect(html).toContain("<svg");
    expect(html).toContain(BRAND_ICONS.notion.path);
  });

  it("falls back to Cortex catalog icon when vendor is not in curated map", () => {
    const html = renderToStaticMarkup(
      React.createElement(ServerIcon, {
        entry: {
          id: 42,
          name: "com.acme-rare/mcp",
          title: "Acme Rare",
          url: "https://mcp.acme-rare.example/mcp",
          official: true,
          hasIcon: true,
        },
      }),
    );
    expect(html).toContain('data-icon="registry"');
    expect(html).toContain('src="/api/connections/catalog/42/icon"');
  });

  it("ignores brand map for unofficial entries and uses registry icon when available", () => {
    const html = renderToStaticMarkup(
      React.createElement(ServerIcon, {
        entry: {
          id: 77,
          name: "com.github/community-fork",
          title: "Community GitHub",
          url: "https://example.org/mcp",
          official: false,
          hasIcon: true,
        },
      }),
    );
    expect(html).toContain('data-icon="registry"');
    expect(html).toContain('src="/api/connections/catalog/77/icon"');
  });

  it("falls back to initial letter monogram when neither brand nor registry icon exists", () => {
    const html = renderToStaticMarkup(
      React.createElement(ServerIcon, {
        entry: {
          id: 99,
          name: "com.zebra-internal/mcp",
          title: "Zebra Internal",
          url: "https://mcp.zebra-internal.local/mcp",
          official: false,
          hasIcon: false,
        },
      }),
    );
    expect(html).not.toContain('data-icon="brand"');
    expect(html).not.toContain('data-icon="registry"');
    expect(html).toContain(">Z</span>");
  });
});
