import { describe, it, expect, vi } from "vitest";

// Mock @/server/db before importing org-chart so importing it never constructs
// the Neon adapter (db.ts builds a client at import time). We only test the pure
// buildOrgLayout function here.
vi.mock("@/server/db", () => ({ prisma: {} }));

import {
  buildOrgLayout,
  reportsToCreatesCycle,
  type OrgUser,
} from "@/server/queries/org-chart";
import type { UserRole } from "@/generated/prisma/enums";

const u = (
  id: string,
  reportsToId: string | null,
  role: UserRole = "RECRUITER",
): OrgUser => ({ id, fullName: id, role, reportsToId, team: null });

// CEO → M → (L1, L2); L1 → (r1, r2)
const TREE: OrgUser[] = [
  u("ceo", null, "MANAGER"),
  u("m", "ceo", "MANAGER"),
  u("l1", "m", "TEAM_LEAD"),
  u("l2", "m", "TEAM_LEAD"),
  u("r1", "l1"),
  u("r2", "l1"),
];

describe("buildOrgLayout", () => {
  it("emits one node per user and one edge per reporting link", () => {
    const { nodes, edges } = buildOrgLayout(TREE);
    expect(nodes).toHaveLength(6);
    expect(edges).toHaveLength(5); // everyone but the root reports to someone
  });

  it("every edge's endpoints exist as nodes", () => {
    const { nodes, edges } = buildOrgLayout(TREE);
    const ids = new Set(nodes.map((n) => n.id));
    for (const e of edges) {
      expect(ids.has(e.source)).toBe(true);
      expect(ids.has(e.target)).toBe(true);
    }
  });

  it("stacks the hierarchy by depth (parent above its reports)", () => {
    const pos = Object.fromEntries(
      buildOrgLayout(TREE).nodes.map((n) => [n.id, n.position]),
    );
    expect(pos.ceo.y).toBeLessThan(pos.m.y);
    expect(pos.m.y).toBeLessThan(pos.l1.y);
    expect(pos.l1.y).toBeLessThan(pos.r1.y);
    // A parent of non-leaf reports sits above and between them (dagre centers).
    const [lo, hi] = [Math.min(pos.l1.x, pos.l2.x), Math.max(pos.l1.x, pos.l2.x)];
    expect(pos.m.x).toBeGreaterThanOrEqual(lo);
    expect(pos.m.x).toBeLessThanOrEqual(hi);
  });

  it("stacks 2+ leaf reports in one column under their manager", () => {
    const { nodes, edges } = buildOrgLayout(TREE);
    const pos = Object.fromEntries(nodes.map((n) => [n.id, n.position]));
    expect(pos.r1.x).toBe(pos.r2.x); // one column
    expect(pos.r2.y).toBeGreaterThan(pos.r1.y);
    expect(pos.r1.x).toBeGreaterThan(pos.l1.x); // indented right of the spine
    expect(edges.find((e) => e.target === "r1")).toMatchObject({
      sourceHandle: "stack",
      targetHandle: "left",
    });
    // l1 has non-leaf siblings only via m, so m → l1 stays a normal edge.
    expect(edges.find((e) => e.target === "l1")?.sourceHandle).toBeUndefined();
  });

  it("a team of 8 leaves stays narrow (no wide row)", () => {
    const team = [u("lead", null, "TEAM_LEAD"), ...Array.from({ length: 8 }, (_, i) => u(`r${i}`, "lead"))];
    const xs = buildOrgLayout(team).nodes.map((n) => n.position.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(100);
  });

  it("a single leaf report keeps the normal top-down layout", () => {
    const { edges } = buildOrgLayout([u("lead", null), u("solo", "lead")]);
    expect(edges[0].sourceHandle).toBeUndefined();
  });

  it("never collapses two nodes onto the same coordinate", () => {
    const seen = new Set<string>();
    for (const n of buildOrgLayout(TREE).nodes) {
      const key = `${n.position.x},${n.position.y}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  it("is cycle-safe: a self- or mutual-reference still renders every node", () => {
    // a → b → a is a cycle with no real root; both must still get a position.
    const cyclic: OrgUser[] = [u("a", "b"), u("b", "a"), u("solo", null)];
    const { nodes } = buildOrgLayout(cyclic);
    expect(nodes).toHaveLength(3);
    expect(nodes.every((n) => Number.isFinite(n.position.x))).toBe(true);
  });

  it("treats a dangling reportsToId (missing user) as a root, not an edge", () => {
    const { edges, nodes } = buildOrgLayout([u("orphan", "ghost")]);
    expect(nodes).toHaveLength(1);
    expect(edges).toHaveLength(0); // "ghost" isn't a node → no edge
  });
});

describe("reportsToCreatesCycle", () => {
  // ceo → m → l1 → r1  (each reports up to the next)
  const chain = [
    { id: "ceo", reportsToId: null },
    { id: "m", reportsToId: "ceo" },
    { id: "l1", reportsToId: "m" },
    { id: "r1", reportsToId: "l1" },
  ];

  it("rejects self-reporting", () => {
    expect(reportsToCreatesCycle(chain, "m", "m")).toBe(true);
  });

  it("rejects reporting to a direct descendant", () => {
    // ceo can't report to m (m already reports up to ceo)
    expect(reportsToCreatesCycle(chain, "ceo", "m")).toBe(true);
  });

  it("rejects reporting to an indirect descendant", () => {
    // ceo can't report to r1 (r1 → l1 → m → ceo)
    expect(reportsToCreatesCycle(chain, "ceo", "r1")).toBe(true);
  });

  it("allows a valid upward reporting line", () => {
    // r1 reporting to ceo (skip-level) closes no loop
    expect(reportsToCreatesCycle(chain, "r1", "ceo")).toBe(false);
  });

  it("allows reporting to an unrelated branch", () => {
    const forest = [
      ...chain,
      { id: "m2", reportsToId: "ceo" },
      { id: "r2", reportsToId: "m2" },
    ];
    expect(reportsToCreatesCycle(forest, "r2", "l1")).toBe(false);
  });
});
