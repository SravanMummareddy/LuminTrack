"use client";

import { useEffect } from "react";

/** On a narrow screen the Settings tab strip scrolls sideways; bring the tab
 *  you're on into view so you can see where you are. */
export function ActiveTabScroller({ tab }: { tab: string }) {
  useEffect(() => {
    document
      .querySelector('[aria-label="Settings sections"] [aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [tab]);
  return null;
}
