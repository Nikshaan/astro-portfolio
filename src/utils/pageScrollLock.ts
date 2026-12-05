let gutterSupport: boolean | null = null;

export function hasStableScrollbarGutter(): boolean {
  if (gutterSupport === null) {
    gutterSupport =
      typeof CSS !== "undefined" &&
      typeof CSS.supports === "function" &&
      CSS.supports("scrollbar-gutter", "stable");
  }
  return gutterSupport;
}

export function lockPageScroll(): void {
  const root = document.documentElement;
  if (!hasStableScrollbarGutter()) {
    root.style.setProperty(
      "--scrollbar-width",
      `${window.innerWidth - root.clientWidth}px`,
    );
    document.body.style.paddingRight = "var(--scrollbar-width, 0px)";
  }
  root.style.overflow = "hidden";
}

export function unlockPageScroll(): void {
  const root = document.documentElement;
  root.style.overflow = "";
  if (!hasStableScrollbarGutter()) {
    document.body.style.paddingRight = "";
    root.style.removeProperty("--scrollbar-width");
  }
}
