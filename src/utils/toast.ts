let toastEl: HTMLDivElement | null = null;
let hideTimer: number | null = null;

export function showToast(message: string, duration = 1800): void {
  if (typeof document === "undefined") return;
  if (!toastEl || !toastEl.isConnected) {
    toastEl = document.createElement("div");
    toastEl.className = "site-toast";
    toastEl.setAttribute("role", "status");
    toastEl.setAttribute("aria-live", "polite");
    document.body.appendChild(toastEl);
  }
  const el = toastEl;
  el.textContent = message;
  requestAnimationFrame(() => el.setAttribute("data-show", ""));
  if (hideTimer !== null) window.clearTimeout(hideTimer);
  hideTimer = window.setTimeout(() => {
    el.removeAttribute("data-show");
    hideTimer = null;
  }, duration);
}

const CLIPBOARD_TIMEOUT_MS = 1000;

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      const settled = await Promise.race([
        navigator.clipboard.writeText(text).then(() => true),
        new Promise<false>((resolve) => window.setTimeout(() => resolve(false), CLIPBOARD_TIMEOUT_MS)),
      ]);
      if (settled) return true;
    }
  } catch {}
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export async function copyWithToast(text: string, success: string): Promise<void> {
  const ok = await copyText(text);
  showToast(ok ? success : "Couldn't copy — try selecting it instead");
}
