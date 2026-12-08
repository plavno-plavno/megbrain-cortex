import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { translate } from "./index";
import en from "./en.json";

describe("переводы консоли", () => {
  it("в каждом словаре есть все строки кода, подстановки совпадают", () => {
    // Сборщик ключей падает с ненулевым кодом, если чего-то не хватает.
    expect(() => execFileSync("node", [path.join(__dirname, "../../scripts/i18n-keys.mjs"), "--check"], { stdio: "pipe" })).not.toThrow();
  });

  it("перевод с подстановкой; строки без перевода — по-русски", () => {
    expect(translate(en, "Язык системы: {name}.", { name: "English" })).toBe("System language: English.");
    expect(translate(en, "Нет такой строки")).toBe("Нет такой строки");
  });
});
