import { z } from "zod";
import { emptyToUndefined, optionalText } from "@/lib/validation/common";
import type { BackoutParty, BackoutReason } from "@/generated/prisma/enums";

/**
 * Backouts: a deal that fell through before the person started. (Someone who
 * started and then left is an *ended* placement.) Shared by the popup, the
 * server actions and the Backed out list.
 */

export const BACKOUT_PARTY_LABEL: Record<BackoutParty, string> = {
  CANDIDATE: "Candidate",
  CLIENT: "Client",
  VENDOR: "Vendor",
};
export const BACKOUT_PARTIES = Object.keys(BACKOUT_PARTY_LABEL) as BackoutParty[];

export const BACKOUT_REASON_LABEL: Record<BackoutReason, string> = {
  ANOTHER_OFFER: "Took another offer",
  COUNTER_OFFER: "Accepted counter-offer",
  PERSONAL: "Personal reasons",
  POSITION_CANCELLED: "Position cancelled",
  BUDGET_CUT: "Budget cut",
  CHOSE_SOMEONE_ELSE: "Chose someone else",
  BACKGROUND_CHECK: "Background check or paperwork",
  LOST_REQUIREMENT: "Lost the requirement",
  PAPERWORK: "Paperwork",
  RATE: "Rate",
  OTHER: "Other",
};

/** The reasons that make sense for each party, in display order. */
export const BACKOUT_REASONS: Record<BackoutParty, BackoutReason[]> = {
  CANDIDATE: ["ANOTHER_OFFER", "COUNTER_OFFER", "RATE", "PERSONAL", "OTHER"],
  CLIENT: ["POSITION_CANCELLED", "BUDGET_CUT", "CHOSE_SOMEONE_ELSE", "BACKGROUND_CHECK", "OTHER"],
  VENDOR: ["LOST_REQUIREMENT", "RATE", "PAPERWORK", "OTHER"],
};

/** Reasons that mean there's no seat left to refill. */
export function isPositionGone(reason: BackoutReason | null | undefined): boolean {
  return (
    reason === "POSITION_CANCELLED" ||
    reason === "BUDGET_CUT" ||
    reason === "LOST_REQUIREMENT"
  );
}

/** "Client: Position cancelled" — older rows have neither ("Not recorded"). */
export function backoutSummary(
  by: BackoutParty | null | undefined,
  reason: BackoutReason | null | undefined,
): string {
  if (!by) return "Not recorded";
  return reason
    ? `${BACKOUT_PARTY_LABEL[by]}: ${BACKOUT_REASON_LABEL[reason]}`
    : BACKOUT_PARTY_LABEL[by];
}

/** The columns' "not backed out" state. */
export const NO_BACKOUT = {
  backedOutBy: null,
  backoutReason: null,
  backoutNote: null,
  backedOutAt: null,
  backedOutFrom: null,
} as const;

const enumOf = <T extends string>(m: Record<T, string>) =>
  Object.keys(m) as [T, ...T[]];

export const backoutSchema = z
  .object({
    by: z.enum(enumOf(BACKOUT_PARTY_LABEL), { error: "Pick who backed out." }),
    reason: z.enum(enumOf(BACKOUT_REASON_LABEL), { error: "Pick a reason." }),
    // yyyy-MM-dd → noon UTC, so it reads as the same day in every US / India zone.
    date: z.preprocess(
      emptyToUndefined,
      z
        .string({ error: "Pick a date." })
        .regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date.")
        .transform((s) => new Date(`${s}T12:00:00Z`))
        .refine((d) => !Number.isNaN(d.getTime()), "Pick a date.")
        // A day of slack: "today" can be ahead of the server's UTC day.
        .refine((d) => d.getTime() <= Date.now() + 86_400_000, "The date can't be in the future."),
    ),
    note: optionalText.transform((n) => n ?? null),
  })
  .refine((d) => BACKOUT_REASONS[d.by].includes(d.reason), {
    path: ["reason"],
    message: "Pick a reason.",
  });

export type BackoutInput = z.infer<typeof backoutSchema>;

export function parseBackout(formData: FormData) {
  return backoutSchema.safeParse({
    by: formData.get("backedOutBy") ?? undefined,
    reason: formData.get("backoutReason") ?? undefined,
    date: formData.get("backedOutAt") ?? "",
    note: formData.get("note") ?? "",
  });
}
