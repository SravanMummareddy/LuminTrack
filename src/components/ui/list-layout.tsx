"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { SavedViews } from "./saved-views";

// The table owns column preferences. Mount its menu in the toolbar so the
// visual and keyboard order agree without duplicating that state.
const ColumnsTarget = createContext<HTMLElement | null>(null);
const RegisterTarget = createContext<((node: HTMLDivElement | null) => void) | null>(null);

export function ListLayout({ children, total }: { children: ReactNode; total: number }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  return (
    <RegisterTarget.Provider value={setTarget}>
      <ColumnsTarget.Provider value={target}>
        <div className="space-y-2.5">
          {children}
          <span role="status" className="sr-only">{total} {total === 1 ? "result" : "results"}</span>
        </div>
      </ColumnsTarget.Provider>
    </RegisterTarget.Provider>
  );
}

export function ListColumns({ children }: { children: ReactNode }) {
  const target = useContext(ColumnsTarget);
  return target ? createPortal(children, target) : null;
}

export function ListTools({ viewsKey, basePath }: { viewsKey?: string; basePath: string }) {
  const register = useContext(RegisterTarget);
  return (
    <div className="relative ml-auto flex max-w-full items-center justify-end gap-2">
      {viewsKey && <SavedViews storageKey={viewsKey} basePath={basePath} />}
      {register && <div ref={register} className="shrink-0 empty:hidden" />}
    </div>
  );
}
