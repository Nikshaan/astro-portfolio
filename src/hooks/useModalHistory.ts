import { useEffect, useRef } from "react";

const baseUrl = () => window.location.pathname + window.location.search;

export function modalKeyFromHash(): string | null {
  if (typeof window === "undefined") return null;
  const nav = performance.getEntriesByType("navigation")[0] as
    | PerformanceNavigationTiming
    | undefined;
  if (nav?.type === "back_forward") return null;
  const key = decodeURIComponent(window.location.hash.replace(/^#/, ""));
  return key || null;
}

export function useModalHistory(
  key: string | null,
  open: boolean,
  onClose: () => void,
): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closedByPopRef = useRef(false);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (!open || !key || typeof window === "undefined") return;
    wasOpenRef.current = true;
    const state = window.history.state ?? {};
    const url = `${baseUrl()}#${encodeURIComponent(key)}`;
    try {
      if (state.modalKey && state.modalKey !== key) {
        window.history.replaceState({ ...state, modalKey: key }, "", url);
      } else if (!state.modalKey) {
        if (window.location.hash) window.history.replaceState(state, "", baseUrl());
        window.history.pushState({ ...state, modalKey: key }, "", url);
      }
    } catch {}

    const onPop = () => {
      if (window.history.state?.modalKey === key) return;
      closedByPopRef.current = true;
      onCloseRef.current();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [open, key]);

  useEffect(() => {
    if (open || !wasOpenRef.current) return;
    wasOpenRef.current = false;
    if (closedByPopRef.current) {
      closedByPopRef.current = false;
      return;
    }
    if (window.history.state?.modalKey) window.history.back();
  }, [open]);
}

export function useHashModalOpen(open: (key: string) => void): void {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const onHashChange = () => {
      if (window.history.state?.modalKey) return;
      const key = decodeURIComponent(window.location.hash.replace(/^#/, ""));
      if (key) openRef.current(key);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);
}
