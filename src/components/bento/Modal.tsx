import React, { useEffect, useLayoutEffect, useRef, useCallback } from "react";
import { m, motion, AnimatePresence } from "framer-motion";
import { X } from "lucide-react";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { lockPageScroll, unlockPageScroll } from "../../utils/pageScrollLock";
import { useModalHistory } from "../../hooks/useModalHistory";

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export interface BentoModalProps {
  open: boolean;
  onClose: () => void;
  layoutId?: string;
  titleId: string;
  closeLabel: string;
  contentRef?: React.RefObject<HTMLDivElement | null>;
  initialScrollTop?: number;
  headerActions?: React.ReactNode;
  historyKey?: string;
  children: React.ReactNode;
}

export default function BentoModal({
  open,
  onClose,
  layoutId,
  titleId,
  closeLabel,
  contentRef,
  initialScrollTop = 0,
  headerActions,
  historyKey,
  children,
}: BentoModalProps) {
  const trapRef = useFocusTrap(open);
  useModalHistory(historyKey ?? null, open, onClose);
  const localContentRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = contentRef ?? localContentRef;

  const lastLayoutIdRef = useRef(layoutId);
  const lastChildrenRef = useRef(children);
  const lastHeaderActionsRef = useRef(headerActions);
  const lastTitleIdRef = useRef(titleId);

  if (open) {
    if (layoutId) lastLayoutIdRef.current = layoutId;
    if (children) lastChildrenRef.current = children;
    if (headerActions) lastHeaderActionsRef.current = headerActions;
    if (titleId) lastTitleIdRef.current = titleId;
  }

  const activeLayoutId = layoutId || lastLayoutIdRef.current;
  const activeChildren = children ?? lastChildrenRef.current;
  const activeHeaderActions = headerActions ?? lastHeaderActionsRef.current;
  const activeTitleId = titleId || lastTitleIdRef.current;

  const focusKeyRef = useRef<string | null>(null);
  const shellLayoutIdRef = useRef(activeLayoutId);
  useLayoutEffect(() => {
    if (shellLayoutIdRef.current === activeLayoutId) return;
    shellLayoutIdRef.current = activeLayoutId;
    const shell = trapRef.current;
    if (!open || !shell || shell.contains(document.activeElement)) return;
    const key = focusKeyRef.current;
    const target =
      (key && shell.querySelector<HTMLElement>(`[data-focus-key="${key}"]`)) ||
      shell.querySelector<HTMLElement>("[data-autofocus]");
    target?.focus({ preventScroll: true });
  }, [activeLayoutId, open, trapRef]);

  useEffect(() => {
    return () => unlockPageScroll();
  }, []);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    lockPageScroll();
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, onClose]);

  useEffect(() => {
    if (!open || initialScrollTop <= 0) return;
    const frame = requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = initialScrollTop;
    });
    return () => cancelAnimationFrame(frame);
  }, [open, initialScrollTop, scrollRef]);

  const handleExitComplete = useCallback(() => {
    unlockPageScroll();
  }, []);

  return (
    <AnimatePresence onExitComplete={handleExitComplete}>
      {open && (
        <m.div
          key="modal-overlay"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-8"
        >
          <m.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22, ease: "easeOut" }}
            onClick={onClose}
            className="absolute inset-0 bg-[var(--surface-overlay)] backdrop-blur-md"
          />

          <motion.div
            key={activeLayoutId}
            ref={trapRef}
            layoutId={activeLayoutId}
            data-bento-shell=""
            data-bento-frozen=""
            role="dialog"
            aria-modal="true"
            data-history-modal={activeLayoutId}
            onFocus={(e) => {
              focusKeyRef.current = (e.target as HTMLElement).dataset.focusKey ?? null;
            }}
            aria-labelledby={activeTitleId}
            className={cn(
              "relative w-full max-w-2xl max-h-[80vh] overflow-hidden rounded-[var(--radius-card)] border shadow-2xl flex flex-col",
              "bg-[var(--surface-card)] border-[var(--border-strong)] text-[var(--text-primary)]",
            )}
          >
            <div className="absolute top-4 right-4 z-20 flex items-center gap-2">
              {activeHeaderActions}
              <button
                data-autofocus
                onClick={(e) => {
                  e.stopPropagation();
                  onClose();
                }}
                aria-label={closeLabel}
                className="p-2 rounded-full bg-[var(--surface-raised)] hover:bg-[var(--border-subtle)] transition-colors cursor-pointer"
              >
                <X size={20} aria-hidden="true" />
              </button>
            </div>

            <div
              ref={scrollRef}
              data-modal-scroll=""
              className="flex-1 overflow-y-auto p-8 custom-scrollbar min-h-0"
            >
              {activeChildren}
            </div>
          </motion.div>
        </m.div>
      )}
    </AnimatePresence>
  );
}
