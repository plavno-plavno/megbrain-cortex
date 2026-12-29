import { expect, it } from "vitest";
import { sourceAllowed } from "./connectors";

it("applies independent mode, sharing and backfill limits in the approval panel", () => {
  const account = { mode: "account" as const, audience: "shared:team", days: 10 };
  const bot = { ...account, mode: "bot" as const, days: 0 };
  const policy = { account: true, bot: false, historyDays: 10, allowAccountSharing: false, externalModels: false };
  expect(sourceAllowed(policy, account)).toBe(false);
  expect(sourceAllowed(policy, { ...account, audience: "personal:user:1" })).toBe(true);
  expect(sourceAllowed(policy, bot)).toBe(false);
  expect(sourceAllowed({ ...policy, bot: true, account: false }, bot)).toBe(true);
  expect(sourceAllowed({ ...policy, allowAccountSharing: true }, account)).toBe(true);
  expect(sourceAllowed({ ...policy, allowAccountSharing: true, historyDays: 9 }, account)).toBe(false);
});
