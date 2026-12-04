import { RotateCw } from "lucide-react";

interface LoadErrorProps {
  what: string;
  onRetry: () => void;
  className?: string;
}

export default function LoadError({ what, onRetry, className }: LoadErrorProps) {
  return (
    <div
      className={`flex flex-col items-center justify-center gap-2 text-center ${className ?? ""}`}
      role="status"
    >
      <p className="type-body-sm text-[var(--text-tertiary)]">Couldn't load {what} right now.</p>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onRetry();
        }}
        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-3 py-1 type-caption font-semibold text-[var(--text-secondary)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] cursor-pointer"
      >
        <RotateCw size={12} aria-hidden="true" />
        Retry
      </button>
    </div>
  );
}
