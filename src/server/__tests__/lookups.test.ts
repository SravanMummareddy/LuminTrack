import { describe, it, expect, vi } from "vitest";
import type { Tx } from "@/server/db";
import { rememberTeamMemberAsSource } from "@/server/lookups";

function fakeTx(existing: { id: string } | null) {
  const findFirst = vi.fn().mockResolvedValue(existing);
  const create = vi.fn().mockResolvedValue({ id: "new" });
  return { tx: { referrer: { findFirst, create } } as unknown as Tx, findFirst, create };
}

describe("rememberTeamMemberAsSource (PF-2)", () => {
  it("adds a new team member to the org's Source-by list", async () => {
    const { tx, findFirst, create } = fakeTx(null);
    await rememberTeamMemberAsSource(tx, "org1", { fullName: "  Asha Rao ", email: "a@x.com" }, "u1");
    expect(findFirst.mock.calls[0][0].where).toEqual({
      organizationId: "org1",
      name: { equals: "Asha Rao", mode: "insensitive" },
    });
    expect(create).toHaveBeenCalledWith({
      data: { organizationId: "org1", name: "Asha Rao", email: "a@x.com", createdById: "u1" },
    });
  });

  it("skips a name that is already a source", async () => {
    const { tx, create } = fakeTx({ id: "r1" });
    await rememberTeamMemberAsSource(tx, "org1", { fullName: "Asha Rao" }, "u1");
    expect(create).not.toHaveBeenCalled();
  });

  it("skips a blank name", async () => {
    const { tx, findFirst } = fakeTx(null);
    await rememberTeamMemberAsSource(tx, "org1", { fullName: "  " }, "u1");
    expect(findFirst).not.toHaveBeenCalled();
  });
});
