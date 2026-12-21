"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { DateField } from "@/components/ui/date-field";
import { useToast } from "@/components/ui/toast";
import { changeJobStatus } from "@/server/actions/jobs";
import type { OfferClose } from "@/lib/form-state";

/**
 * PF-7: right after a submission moves to Offer accepted, offer to close the
 * requirement as Filled. The start date may be a rough estimate — the team
 * closes on the (often verbal) offer, before the date is firm.
 */
export function OfferCloseDialog({
  offer,
  onClose,
}: {
  offer: OfferClose;
  onClose: () => void;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [start, setStart] = useState(offer.expectedStart ?? "");
  // On Joined the date is the real start, not a guess.
  const [estimated, setEstimated] = useState(!offer.joined);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  function fill() {
    if (!start) return setError("Pick an expected start date (a rough one is fine).");
    setError(null);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("id", offer.jobId);
      fd.set("status", "FILLED");
      fd.set("startDate", start);
      if (estimated) fd.set("startDateEstimated", "1");
      const res = await changeJobStatus({}, fd);
      if (res?.error) return setError(res.error);
      toast({ tone: "success", title: "Requirement marked Filled" });
      onClose();
      router.refresh();
    });
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={offer.joined ? "Joined. Close the requirement?" : "Offer accepted — close the requirement?"}
      description={`${offer.candidateName} ${offer.joined ? "joined" : "accepted the offer for"} "${offer.jobTitle}". Mark it Filled so it leaves the open list.`}
    >
      <label htmlFor="offer-start" className="text-sm font-medium text-slate-700">
        {offer.joined ? "Start date" : "Expected start date"}
      </label>
      <div className="mt-1.5 flex items-center gap-3">
        <DateField id="offer-start" value={start} onChange={setStart} className="flex-1" />
        <label className="flex items-center gap-1.5 text-sm text-slate-600">
          <input
            type="checkbox"
            checked={estimated}
            onChange={(e) => setEstimated(e.target.checked)}
          />
          Estimated
        </label>
      </div>
      {!offer.joined && (
        <p className="mt-1.5 text-xs text-slate-500">
          A rough date is fine — update it once the start is confirmed. The placement is
          created on &ldquo;Mark joined&rdquo;.
        </p>
      )}
      {error && <p className="mt-3 text-sm text-rose-600">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={onClose}>
          Keep it open
        </Button>
        <Button type="button" variant="primary" size="sm" onClick={fill} disabled={isPending}>
          {isPending ? "Saving…" : "Mark filled"}
        </Button>
      </div>
    </Dialog>
  );
}
