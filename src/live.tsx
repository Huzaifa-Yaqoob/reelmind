import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";

import type { LiveChange } from "./types";

interface LiveContextValue {
  version: number;
  change: LiveChange | null;
  toast: string | null;
  dismissToast: () => void;
}

const LiveContext = createContext<LiveContextValue | null>(null);

/**
 * One listener for the whole app. The Rust side polls a cheap database fingerprint
 * and emits `reelmind://changed` whenever the MCP server writes.
 */
export function LiveDataProvider({ children }: { children: ReactNode }) {
  const [version, setVersion] = useState(0);
  const [change, setChange] = useState<LiveChange | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;

    let cancelled = false;
    let unlisten: (() => void) | null = null;

    listen<LiveChange>("reelmind://changed", (event) => {
      if (cancelled) return;
      setVersion((value) => value + 1);
      setChange(event.payload);

      const added = Number(event.payload.newRecommendations ?? 0);
      if (added > 0) {
        setToast(`The agent added ${added} ${added === 1 ? "pick" : "picks"} to your inbox.`);
      }
    })
      .then((dispose) => {
        if (cancelled) dispose();
        else unlisten = dispose;
      })
      .catch(() => {
        // Browser preview: no Tauri event bridge.
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 7000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  return (
    <LiveContext.Provider
      value={{ version, change, toast, dismissToast: () => setToast(null) }}
    >
      {children}
    </LiveContext.Provider>
  );
}

export function useLiveData(): LiveContextValue {
  const context = useContext(LiveContext);
  if (!context) {
    throw new Error("useLiveData must be used inside LiveDataProvider");
  }
  return context;
}
