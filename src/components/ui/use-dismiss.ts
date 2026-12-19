"use client";

import { useEffect } from "react";

/**
 * Closes an open popover the ways keyboard and mouse users expect (audit LT-08):
 * - Escape → close and return focus to the trigger (the first button inside);
 * - a click outside, or Tab moving focus outside → close.
 * `getRoot` returns the element wrapping both the trigger and the panel.
 */
export function useDismiss(
  open: boolean,
  getRoot: () => HTMLElement | null | undefined,
  close: () => void,
) {
  useEffect(() => {
    if (!open) return;
    const outside = (t: EventTarget | null) => {
      const root = getRoot();
      return !!root && t instanceof Node && !root.contains(t);
    };
    const onDown = (e: MouseEvent) => outside(e.target) && close();
    const onFocus = (e: FocusEvent) => outside(e.target) && close();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const root = getRoot();
      if (!root) return;
      close();
      root.querySelector<HTMLElement>("button, [tabindex='0']")?.focus();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("keydown", onKey);
    };
    // getRoot/close are fresh each render; re-subscribing only on `open` is
    // enough because they read refs/state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}
