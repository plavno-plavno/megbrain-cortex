import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Markdown } from "./markdown";

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} openLink={() => {}} />);

describe("Markdown ответа помощника", () => {
  it("жирный, курсив, код, списки и заголовки", () => {
    const h = html("# Итог\n\n- **Инструкции** — *полный* текст\n- `registry:web.fetch@1`\n\n1. раз\n2. два");
    expect(h).toContain("<strong>Инструкции</strong>");
    expect(h).toContain("<em>полный</em>");
    expect(h).toContain("<code");
    expect(h).toMatch(/<ul[^>]*>.*<li>/);
    expect(h).toMatch(/<ol[^>]*>/);
    expect(h).toContain("Итог</p>");
  });
  it("таблица, цитата и разделитель", () => {
    const h = html("| Поставщик | Цена |\n|---|---|\n| А | **10** |\n\n> важно\n\n---");
    expect(h).toContain("<th");
    expect(h).toContain("<strong>10</strong>");
    expect(h).toContain("<blockquote");
    expect(h).toContain("<hr");
  });
  it("HTML не исполняется, ссылки — только http(s)", () => {
    const h = html('<img src=x onerror="alert(1)"> [a](javascript:alert(1)) [b](https://example.com)');
    expect(h).not.toContain("<img");
    expect(h).toContain("&lt;img");
    expect(h).not.toContain('href="javascript');
    expect(h).toContain('href="https://example.com"');
  });
});
