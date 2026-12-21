import { createHash } from "node:crypto";

/**
 * Two people editing the same record. The form carries a fingerprint of every
 * value it was opened with; on save, a field someone else changed meanwhile is
 * kept when this user didn't touch it, and reported when both changed it.
 * Server-side only (the fingerprint is made and checked there).
 */
export type EditValues = Record<string, string>;

// Browsers post textareas with \r\n, and the schemas trim.
const print = (v: string) =>
  createHash("sha1").update(v.replace(/\r\n/g, "\n").trim()).digest("base64url").slice(0, 12);

export function editBaseline(values: EditValues): string {
  return JSON.stringify(
    Object.fromEntries(Object.entries(values).map(([k, v]) => [k, print(v)])),
  );
}

/** Writes the other person's value into `formData` for fields this user left
 *  alone. Returns the fields both of them changed, differently. */
export function mergeEdit(
  formData: FormData,
  baseline: string,
  latest: EditValues,
): string[] {
  let base: Record<string, unknown>;
  try {
    base = JSON.parse(baseline) ?? {};
  } catch {
    return [];
  }
  const conflicts: string[] = [];
  for (const [field, value] of Object.entries(latest)) {
    const was = base[field];
    if (typeof was !== "string" || was === print(value)) continue; // nobody else changed it
    const mine = print(String(formData.get(field) ?? ""));
    if (mine === was) formData.set(field, value);
    else if (mine !== print(value)) conflicts.push(field);
  }
  return conflicts;
}
