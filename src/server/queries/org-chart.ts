import dagre from "@dagrejs/dagre";
import { getScopedPrisma } from "@/lib/session";
import type { UserRole } from "@/generated/prisma/enums";

export type OrgNodeData = {
  name: string;
  role: UserRole;
  team: string | null;
};

export type OrgFlowNode = {
  id: string;
  type: "orgNode";
  position: { x: number; y: number };
  data: OrgNodeData;
};

export type OrgFlowEdge = {
  id: string;
  source: string;
  target: string;
  /** Stacked reports hang off a spine: parent's "stack" handle → child's "left". */
  sourceHandle?: "stack";
  targetHandle?: "left";
  type?: "step";
};

export type OrgChart = { nodes: OrgFlowNode[]; edges: OrgFlowEdge[] };

// Card size (mirrors OrgNodeCard `w-44` + padding) so dagre reserves the right
// footprint; gaps between siblings (nodesep) and between rows (ranksep).
const NODE_W = 180;
const NODE_H = 80;
const NODE_SEP = 40;
const RANK_SEP = 70;
// A manager whose reports have no reports of their own lists them in one column
// (a spine down the manager's left) instead of one wide row — otherwise a team of
// 8 forces fitView to ~40% zoom. STACK_GAP between cards, STACK_INDENT from the
// manager's left edge to the stacked cards (the spine runs at half of it).
const STACK_GAP = 12;
const STACK_INDENT = 32;

/** The user shape the layout needs (also the query's select). */
export type OrgUser = {
  id: string;
  fullName: string;
  role: UserRole;
  reportsToId: string | null;
  team: { name: string } | null;
};

/**
 * Would making `userId` report to `managerId` close a loop? Walks up from the
 * proposed manager; a cycle exists if we reach `userId` (i.e. the manager
 * already reports, directly or indirectly, to this user). Pure + bounded.
 */
export function reportsToCreatesCycle(
  chain: { id: string; reportsToId: string | null }[],
  userId: string,
  managerId: string,
): boolean {
  if (userId === managerId) return true;
  const parentById = new Map(chain.map((u) => [u.id, u.reportsToId]));
  let cursor: string | null = managerId;
  for (let hops = 0; cursor && hops <= parentById.size; hops++) {
    if (cursor === userId) return true;
    cursor = parentById.get(cursor) ?? null;
  }
  return false;
}

/**
 * Builds positioned nodes + edges from the reporting chain (`reportsToId`).
 * Pure (no DB) so it's unit-testable. Uses dagre to lay out a top-down tree so
 * wide fan-outs and deep chains don't overlap; React Flow just renders at the
 * given coordinates (no client-side layout). Dagre breaks cycles internally, so
 * a stray cycle still lays out instead of hanging; dangling parents drop to roots.
 */
export function buildOrgLayout(users: OrgUser[]): OrgChart {
  const byId = new Map(users.map((u) => [u.id, u]));
  // A reportsToId pointing at a missing/inactive user is treated as a root.
  const parentOf = (id: string) => {
    const p = byId.get(id)?.reportsToId;
    return p && byId.has(p) ? p : null;
  };

  const childrenOf = new Map<string, string[]>();
  for (const u of users) {
    const p = parentOf(u.id);
    if (p) childrenOf.set(p, [...(childrenOf.get(p) ?? []), u.id]);
  }
  // Parents whose 2+ reports are all leaves get a single column placeholder in
  // dagre; the reports are positioned inside it afterwards.
  const stacks = new Map<string, string[]>();
  for (const [p, kids] of childrenOf) {
    if (kids.length >= 2 && kids.every((k) => !childrenOf.has(k))) stacks.set(p, kids);
  }
  const stackedIn = new Map<string, string>(); // child → its parent's stack
  for (const [p, kids] of stacks) for (const k of kids) stackedIn.set(k, p);

  const edges: OrgFlowEdge[] = users
    .filter((u) => parentOf(u.id))
    .map((u) => {
      const source = parentOf(u.id)!;
      const edge: OrgFlowEdge = { id: `${source}->${u.id}`, source, target: u.id };
      return stackedIn.has(u.id)
        ? { ...edge, sourceHandle: "stack", targetHandle: "left", type: "step" }
        : edge;
    });

  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "TB", nodesep: NODE_SEP, ranksep: RANK_SEP });
  g.setDefaultEdgeLabel(() => ({}));
  for (const u of users) {
    if (!stackedIn.has(u.id)) g.setNode(u.id, { width: NODE_W, height: NODE_H });
  }
  for (const [p, kids] of stacks) {
    g.setNode(`stack:${p}`, {
      width: NODE_W + 2 * STACK_INDENT,
      height: kids.length * (NODE_H + STACK_GAP) - STACK_GAP,
    });
    g.setEdge(p, `stack:${p}`);
  }
  for (const e of edges) if (!stackedIn.has(e.target)) g.setEdge(e.source, e.target);
  dagre.layout(g);

  const nodes: OrgFlowNode[] = users.map((u) => {
    const data = { name: u.fullName, role: u.role, team: u.team?.name ?? null };
    const p = stackedIn.get(u.id);
    if (p) {
      // One card per row, right of the spine (which runs STACK_INDENT/2 in from
      // the parent's left edge; dagre centers the column under the parent).
      const box = g.node(`stack:${p}`);
      const i = stacks.get(p)!.indexOf(u.id);
      return {
        id: u.id,
        type: "orgNode",
        position: {
          x: box.x - box.width / 2 + 2 * STACK_INDENT,
          y: box.y - box.height / 2 + i * (NODE_H + STACK_GAP),
        },
        data,
      };
    }
    // Dagre reports node centers; React Flow positions by top-left corner.
    const { x, y } = g.node(u.id);
    return {
      id: u.id,
      type: "orgNode",
      position: { x: x - NODE_W / 2, y: y - NODE_H / 2 },
      data,
    };
  });

  return { nodes, edges };
}

/** The org chart for the current active users, positioned server-side. */
export async function getOrgChart(): Promise<OrgChart> {
  const db = await getScopedPrisma();
  const users = await db.user.findMany({
    where: { isActive: true, showInOrgChart: true },
    select: {
      id: true,
      fullName: true,
      role: true,
      reportsToId: true,
      team: { select: { name: true } },
    },
  });
  return buildOrgLayout(users);
}
