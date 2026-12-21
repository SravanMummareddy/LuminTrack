import { describe, it, expect } from "vitest";
import {
  BACKOUT_PARTIES,
  BACKOUT_REASONS,
  BACKOUT_REASON_LABEL,
  backoutSummary,
  parseBackout,
} from "@/lib/backout";

const form = (f: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(f)) fd.set(k, v);
  return parseBackout(fd);
};
const ok = { backedOutBy: "CLIENT", backoutReason: "BUDGET_CUT", backedOutAt: "2026-07-18" };

describe("backout input", () => {
  it("accepts who, why and when; the note is optional", () => {
    const r = form(ok);
    expect(r.success).toBe(true);
    expect(r.data?.date.toISOString()).toBe("2026-07-18T12:00:00.000Z");
    expect(r.data?.note).toBeNull();
  });
  it.each([
    ["no party", { ...ok, backedOutBy: "" }, "by"],
    ["no reason", { ...ok, backoutReason: "" }, "reason"],
    ["another party's reason", { ...ok, backoutReason: "COUNTER_OFFER" }, "reason"],
    ["no date", { ...ok, backedOutAt: "" }, "date"],
    ["a future date", { ...ok, backedOutAt: "2999-01-01" }, "date"],
    ["an impossible date", { ...ok, backedOutAt: "2026-13-45" }, "date"],
  ])("rejects %s", (_n, input, field) => {
    const r = form(input);
    expect(r.success).toBe(false);
    expect(r.error?.issues[0].path).toEqual([field]);
  });
  it("offers every reason to at least one party", () => {
    const offered = new Set(BACKOUT_PARTIES.flatMap((p) => BACKOUT_REASONS[p]));
    expect([...offered].sort()).toEqual(Object.keys(BACKOUT_REASON_LABEL).sort());
  });
  it("reads older rows as not recorded", () => {
    expect(backoutSummary(null, null)).toBe("Not recorded");
    expect(backoutSummary("VENDOR", "RATE")).toBe("Vendor: Rate");
  });
});
