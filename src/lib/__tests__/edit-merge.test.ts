import { describe, it, expect } from "vitest";
import { editBaseline, mergeEdit } from "@/lib/edit-merge";

const opened = { billRate: "", skills: "", notes: "a\nb" };
const form = (v: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, x] of Object.entries({ ...opened, ...v })) fd.set(k, x);
  return fd;
};

describe("mergeEdit", () => {
  const base = editBaseline(opened);

  it("keeps the other person's change to a field this user left alone", () => {
    const fd = form({ skills: "React" });
    expect(mergeEdit(fd, base, { ...opened, billRate: "90" })).toEqual([]);
    expect(fd.get("billRate")).toBe("90");
    expect(fd.get("skills")).toBe("React");
  });

  it("reports a field both changed, and leaves this user's text in place", () => {
    const fd = form({ billRate: "95" });
    expect(mergeEdit(fd, base, { ...opened, billRate: "90" })).toEqual(["billRate"]);
    expect(fd.get("billRate")).toBe("95");
  });

  it("is quiet when both made the same change, or only line endings differ", () => {
    expect(mergeEdit(form({ billRate: "90" }), base, { ...opened, billRate: "90" })).toEqual([]);
    const fd = form({ notes: "a\r\nb" });
    expect(mergeEdit(fd, base, { ...opened, notes: "new" })).toEqual([]);
    expect(fd.get("notes")).toBe("new");
  });

  it("ignores a missing or broken baseline", () => {
    for (const b of ["", "null", "{", "[]"])
      expect(mergeEdit(form({ billRate: "1" }), b, { ...opened, billRate: "2" })).toEqual([]);
  });
});
