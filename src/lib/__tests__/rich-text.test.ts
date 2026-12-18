import { describe, it, expect } from "vitest";
import { sanitizeRichText, richTextToPlain, isHtml } from "../rich-text";

describe("rich-text job descriptions", () => {
  it("strips scripts, handlers and javascript: links but keeps formatting", () => {
    const out = sanitizeRichText(
      '<p onclick="x()"><strong>Java</strong></p><script>alert(1)</script><a href="javascript:alert(1)">x</a><ul><li>AWS</li></ul>',
    );
    expect(out).not.toMatch(/script|onclick|javascript:/i);
    expect(out).toContain("<strong>Java</strong>");
    expect(out).toContain("<li>AWS</li>");
  });

  it("plain text passes through; HTML becomes readable text", () => {
    expect(isHtml("Old plain JD\nline 2")).toBe(false);
    expect(richTextToPlain("Old plain JD")).toBe("Old plain JD");
    expect(richTextToPlain("<p>Role &amp; team</p><ul><li>AWS</li><li>Java</li></ul>")).toBe(
      "Role & team\n• AWS\n• Java",
    );
  });
});
