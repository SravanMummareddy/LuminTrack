import { Button } from "@/components/ui/button";
import type { FormState } from "@/lib/form-state";

/** Shown inside a form when someone else changed the same field meanwhile.
 *  "Save my version" resubmits that form with `overwrite=1`. */
export function EditConflictNotice({
  state,
  href,
  pending,
}: {
  state: FormState;
  href: string;
  pending: boolean;
}) {
  if (!state.editConflict) return null;
  return (
    <div role="alert" className="space-y-3 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
      <p>
        <strong>{state.error}</strong> You both changed:{" "}
        {state.editConflict.join(", ")}. Their other changes are kept.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" name="overwrite" value="1" variant="secondary" size="sm" disabled={pending}>
          Save my version
        </Button>
        <a href={href} target="_blank" rel="noreferrer" className="font-medium underline">
          See their version
        </a>
      </div>
    </div>
  );
}
