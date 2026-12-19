"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Send } from "lucide-react";
import { Button, buttonClass } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { changeJobStatus } from "@/server/actions/jobs";

/**
 * "Submit a candidate" on a requirement. On hold still accepts submissions
 * (owner 2026-12-18), but first asks — softly — whether to take it off hold.
 * Only offers that when the user may change status.
 */
export function SubmitCandidateButton({
  href,
  jobId,
  onHold,
  canChangeStatus,
}: {
  href: string;
  jobId: string;
  onHold: boolean;
  canChangeStatus: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const label = (
    <>
      <Send className="h-4 w-4" />
      Submit a candidate
    </>
  );

  if (!onHold)
    return (
      <Link href={href} className={buttonClass("primary", "sm")}>
        {label}
      </Link>
    );

  function reopenAndGo() {
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("id", jobId);
      fd.set("status", "OPEN");
      const res = await changeJobStatus({}, fd);
      if (res?.error) setError(res.error);
      else router.push(href);
    });
  }

  return (
    <>
      <button
        type="button"
        className={buttonClass("primary", "sm")}
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
      {open && (
        <Dialog
          open
          onClose={() => setOpen(false)}
          title="This requirement is on hold"
          description={
            canChangeStatus
              ? "You can still submit. Take it off hold first so it shows as open again?"
              : "You can still submit — ask the team lead to take it off hold if it's active again."
          }
        >
          {error && <p className="mb-3 text-sm text-rose-600">{error}</p>}
          <div className="flex justify-end gap-2">
            <Link href={href} className={buttonClass("secondary", "sm")}>
              Submit anyway
            </Link>
            {canChangeStatus && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={reopenAndGo}
                disabled={isPending}
              >
                {isPending ? "Saving…" : "Take off hold & submit"}
              </Button>
            )}
          </div>
        </Dialog>
      )}
    </>
  );
}
