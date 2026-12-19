"use client";

import { useEffect, useId } from "react";

/**
 * A field's error message, wired for assistive tech (audit LT-07):
 * - the control named by `htmlFor` gets aria-invalid + aria-describedby, done
 *   on the DOM so it works for every control type (Input, the custom Select,
 *   SearchSelect, date fields) without each one forwarding aria props;
 * - after a failed save, focus moves to the first invalid control in the form,
 *   so keyboard and screen-reader users land on what needs fixing.
 */
export function FieldError({ htmlFor, error }: { htmlFor?: string; error: string }) {
  const id = useId();

  useEffect(() => {
    const el = htmlFor ? document.getElementById(htmlFor) : null;
    if (!el) return;
    const prevDesc = el.getAttribute("aria-describedby");
    el.setAttribute("aria-invalid", "true");
    el.setAttribute("aria-describedby", prevDesc ? `${prevDesc} ${id}` : id);

    const scope = el.closest("form") ?? document;
    const first = scope.querySelector<HTMLElement>('[aria-invalid="true"]');
    const focused = document.activeElement;
    if (first === el && !(focused instanceof HTMLElement && focused.closest('[aria-invalid="true"]'))) {
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: "center" });
    }
    return () => {
      el.removeAttribute("aria-invalid");
      if (prevDesc) el.setAttribute("aria-describedby", prevDesc);
      else el.removeAttribute("aria-describedby");
    };
  }, [htmlFor, id, error]);

  return (
    <p id={id} className="text-xs font-medium text-red-600">
      {error}
    </p>
  );
}
