import fancyboxCssUrl from "@fancyapps/ui/dist/fancybox/fancybox.css?url";
import { hasStableScrollbarGutter } from "./pageScrollLock";

export interface FancyboxItem {
  src: string;
  thumb?: string;
  caption?: string;
  width?: number;
  height?: number;
}

interface OpenOptions {
  origin?: (slide: { src: string; index: number }) => Element | null | undefined;
  onClose?: () => void;
  thumbs?: boolean;
}

let fancyboxOpen = false;

export function isFancyboxOpen(): boolean {
  return fancyboxOpen;
}

export function ensureFancyboxCss(): void {
  if (typeof document === "undefined" || document.getElementById("fancybox-css")) return;
  const link = document.createElement("link");
  link.id = "fancybox-css";
  link.rel = "stylesheet";
  link.href = fancyboxCssUrl;
  document.head.appendChild(link);
}

export function loadFancybox() {
  ensureFancyboxCss();
  return import("@fancyapps/ui");
}

export async function openFancyboxGallery(
  items: FancyboxItem[],
  startIndex: number,
  options: OpenOptions = {},
): Promise<void> {
  const { Fancybox } = await loadFancybox();
  const root = document.documentElement;
  const compensate = !hasStableScrollbarGutter() && root.style.overflow !== "hidden";

  if (compensate) {
    root.style.setProperty(
      "--scrollbar-width",
      `${window.innerWidth - root.clientWidth}px`,
    );
  }

  fancyboxOpen = true;
  let instance: { close: () => void } | null = null;
  let closedByPop = false;

  try {
    window.history.pushState({ ...(window.history.state ?? {}), fancybox: true }, "");
  } catch {}

  const onPop = () => {
    if (window.history.state?.fancybox) return;
    closedByPop = true;
    instance?.close();
  };
  window.addEventListener("popstate", onPop);

  instance = Fancybox.show(items as any, {
    startIndex: Math.max(0, Math.min(startIndex, items.length - 1)),
    dragToClose: false,
    Hash: false,
    origin: options.origin
      ? (_fancybox: any, slide: any) => {
          const el = options.origin!({ src: slide.src, index: slide.index });
          return el && el.isConnected ? el : null;
        }
      : undefined,
    Thumbs: options.thumbs === false ? false : { type: "classic" },
    Images: { zoom: true },
    on: {
      close: () => {
        window.removeEventListener("popstate", onPop);
        if (!closedByPop && window.history.state?.fancybox) {
          try {
            window.history.back();
          } catch {}
        }
        if (options.onClose) options.onClose();
        else (document.activeElement as HTMLElement | null)?.blur();
      },
      destroy: () => {
        fancyboxOpen = false;
        if (compensate) root.style.removeProperty("--scrollbar-width");
      },
    },
  } as any) as unknown as { close: () => void };
}
