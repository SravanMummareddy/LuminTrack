"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { buttonClass } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";

const DISCARD_PROMPT =
  "You have unsaved changes on this form. Leave and lose them?";

// Every mounted form that currently has unsaved edits. Module-level so the
// app-wide exits below (any link, Back, keyboard shortcuts) can ask one
// question: is anything dirty?
const dirtyForms = new Set<symbol>();

/** True when it's fine to leave: nothing is dirty, or the user agreed to
 *  discard. Used by the keyboard shortcuts and the link/Back guards. */
export function confirmDiscard(): boolean {
  if (dirtyForms.size === 0) return true;
  if (!window.confirm(DISCARD_PROMPT)) return false;
  dirtyForms.clear();
  return true;
}

let globalGuardsInstalled = false;
let backArmedFor: string | null = null;

/** Pushes a duplicate of the current history entry, so pressing Back while a
 *  form is dirty lands on that copy (same page) and we get to ask first. */
function armBack() {
  if (backArmedFor === location.href) return;
  backArmedFor = location.href;
  history.pushState(history.state, "", location.href);
}

function installGlobalGuards() {
  if (globalGuardsInstalled) return;
  globalGuardsInstalled = true;

  // Soft navigation never fires `beforeunload`, so a sidebar / breadcrumb /
  // search-result click used to drop the form silently (audit LT-02). Capture
  // phase on document runs before React's (and next/link's) own handlers.
  document.addEventListener(
    "click",
    (e) => {
      if (dirtyForms.size === 0 || e.defaultPrevented || e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // new tab/window
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (!(a instanceof HTMLAnchorElement)) return;
      if (a.target && a.target !== "_self") return;
      if (a.hasAttribute("download") || a.origin !== location.origin) return;
      if (a.pathname === location.pathname && a.search === location.search) return;
      if (!confirmDiscard()) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );

  // Back button: we land on the duplicate entry from armBack(). Leave → go back
  // once more for real; stay → re-arm.
  window.addEventListener("popstate", () => {
    if (backArmedFor !== location.href || dirtyForms.size === 0) return;
    backArmedFor = null;
    if (confirmDiscard()) history.back();
    else armBack();
  });
}

/**
 * Guards a form with unsaved edits against every way out:
 * - tab close / refresh / hard navigation → the browser's own "Leave site?"
 *   prompt (its text can't be customized — a security rule);
 * - any in-app link, the Back button and the g/n keyboard shortcuts → a
 *   confirm before leaving.
 * The form's own Cancel uses <GuardedCancel> for the branded dialog.
 */
export function useUnsavedChanges(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const id = Symbol("dirty-form");
    dirtyForms.add(id);
    installGlobalGuards();
    // ponytail: the Back guard leaves one duplicate history entry behind after
    // a save (Back then needs one extra press). Next.js has no navigation-block
    // API yet; swap this for it when one lands.
    armBack();
    const handler = (e: BeforeUnloadEvent) => {
      if (dirtyForms.size === 0) return; // user already agreed to discard
      e.preventDefault();
      // Legacy Chrome/Firefox require a returnValue to trigger the prompt.
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => {
      dirtyForms.delete(id);
      window.removeEventListener("beforeunload", handler);
    };
  }, [dirty]);
}

/**
 * A drop-in replacement for the forms' Cancel `<Link>`. When the form is dirty
 * it first asks to discard via the branded ConfirmDialog; when clean it just
 * navigates. Looks identical to the old secondary-styled link.
 */
export function GuardedCancel({
  href,
  dirty,
  children = "Cancel",
  className,
}: {
  href: string;
  dirty: boolean;
  children?: React.ReactNode;
  className?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        className={className ?? buttonClass("secondary")}
        onClick={() => (dirty ? setOpen(true) : router.push(href))}
      >
        {children}
      </button>
      <ConfirmDialog
        open={open}
        onClose={() => setOpen(false)}
        onConfirm={() => {
          setOpen(false);
          router.push(href);
        }}
        title="Discard changes?"
        description="You have unsaved changes on this form. Leaving now will lose them."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
      />
    </>
  );
}

/**
 * A dirty-aware in-form link (e.g. "View candidate" on the bench edit form).
 * Soft navigation doesn't fire `beforeunload`, so a plain <Link> silently drops
 * unsaved edits — this asks to discard first when the form is dirty, else it
 * navigates straight through. Renders as a text link, not a button.
 */
export function GuardedLink({
  href,
  dirty,
  children,
  className = "text-indigo-600 hover:underline",
}: {
  href: string;
  dirty: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        className={className}
        onClick={() => (dirty ? setOpen(true) : router.push(href))}
      >
        {children}
      </button>
      <ConfirmDialog
        open={open}
        onClose={() => setOpen(false)}
        onConfirm={() => {
          setOpen(false);
          router.push(href);
        }}
        title="Discard changes?"
        description="You have unsaved changes on this form. Leaving now will lose them."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
      />
    </>
  );
}
