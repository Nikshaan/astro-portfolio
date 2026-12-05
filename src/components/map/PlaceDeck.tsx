import React, {
  memo,
  useInsertionEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  MAP_THUMB_HEIGHT,
  MAP_THUMB_WIDTH,
  type MapPhotoIndex,
} from "./mapPhotoTypes";
import type { PinCluster } from "./clusterPins";
import { warmFull, warmThumbs } from "./mapPhotos";

export interface DeckTarget {
  cluster: PinCluster;
  x: number;
  y: number;
  pinRadius: number;
  width: number;
  height: number;
  pinEl: SVGElement;
}

interface PlaceDeckProps {
  target: DeckTarget | null;
  photos: MapPhotoIndex | null;
  reducedMotion: boolean;
  rootRef: React.RefObject<HTMLDivElement | null>;
  onHoldOpen: () => void;
  onRelease: () => void;
  onFocusLeave: (next: Element | null) => void;
  onOpenPhoto: (place: string, index: number, origin: Element | null) => void;
}

const MAX_CARDS = 5;
const EDGE = 8;
const GAP = 10;
const HOVER_BUFFER = 14;
const CHIP_DWELL_MS = 90;
const OPEN_EASE = "cubic-bezier(.2,.9,.25,1.15)";
const CLOSE_EASE = "cubic-bezier(.4,0,1,1)";

const DECK_CSS = `
.pd-root{position:absolute;left:0;top:0;z-index:30;display:flex;flex-direction:column;align-items:center;pointer-events:auto;contain:layout style}
.pd-root::before{content:"";position:absolute;inset:-${HOVER_BUFFER}px;z-index:-1;border-radius:24px}
.pd-tip,.pd-tip::before{pointer-events:none}
.pd-root[data-dir="down"]{flex-direction:column-reverse}
.pd-head{display:flex;flex-wrap:wrap;justify-content:center;gap:6px;max-width:100%;margin:0 0 8px}
.pd-root[data-dir="down"] .pd-head{margin:8px 0 0}
.pd-tip .pd-head{margin:0}
.pd-label{display:inline-flex;align-items:baseline;gap:8px;padding:6px 12px;border-radius:8px;background:var(--text-primary);color:var(--surface-page);font-size:var(--type-body-sm);font-weight:700;white-space:nowrap;box-shadow:0 8px 20px -8px rgba(0,0,0,.45)}
.pd-label-count{font-weight:500;opacity:.7;font-variant-numeric:tabular-nums}
.pd-caret{width:0;height:0;border-left:6px solid transparent;border-right:6px solid transparent;border-top:6px solid var(--text-primary)}
.pd-chip{appearance:none;display:inline-flex;align-items:baseline;gap:6px;padding:4px 10px;border-radius:999px;border:1px solid var(--border-subtle);background:var(--surface-card);color:var(--text-secondary);font-size:var(--type-caption);font-weight:600;line-height:1.4;white-space:nowrap;cursor:pointer;box-shadow:0 4px 12px -6px rgba(0,0,0,.35);transition:background-color .15s,color .15s,border-color .15s}
.pd-chip[aria-selected="true"]{background:var(--text-primary);color:var(--surface-page);border-color:transparent}
.pd-chip[aria-disabled="true"]{cursor:default;opacity:.55}
.pd-chip:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.pd-chip-count{opacity:.65;font-variant-numeric:tabular-nums}
.pd-fan{position:relative;flex:none}
.pd-card{position:absolute;padding:0;margin:0;border:0;background:none;cursor:pointer;border-radius:10px;-webkit-tap-highlight-color:transparent}
.pd-card-inner{position:absolute;inset:0;display:block;overflow:hidden;border-radius:10px;border:2px solid var(--surface-card);box-shadow:0 12px 24px -10px rgba(0,0,0,.5),0 2px 6px rgba(0,0,0,.18);transition:transform .2s cubic-bezier(.2,.9,.25,1.1)}
.pd-img{display:block;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .18s ease-out}
.pd-img[data-loaded]{opacity:1}
.pd-more{position:absolute;right:6px;bottom:6px;padding:2px 7px;border-radius:999px;background:rgba(0,0,0,.62);color:#fff;font-size:var(--type-caption);font-weight:700;font-variant-numeric:tabular-nums}
.pd-card:focus-visible{outline:none;z-index:20!important}
.pd-card:focus-visible .pd-card-inner{border-color:var(--accent)}
.pd-root[data-dir="up"] .pd-card:focus-visible .pd-card-inner{transform:translateY(-10px) scale(1.05)}
.pd-root[data-dir="down"] .pd-card:focus-visible .pd-card-inner{transform:translateY(10px) scale(1.05)}
.pd-card[data-active]{z-index:20!important}
.pd-root[data-dir="up"] .pd-card[data-active] .pd-card-inner{transform:translateY(-12px) scale(1.04)}
.pd-root[data-dir="down"] .pd-card[data-active] .pd-card-inner{transform:translateY(12px) scale(1.04)}
.pd-hit{position:absolute;inset:0;z-index:40;cursor:pointer;-webkit-tap-highlight-color:transparent}
.pd-bridge{flex:none;height:${GAP}px}
@media (prefers-reduced-motion:reduce){.pd-card-inner,.pd-img,.pd-chip{transition:none}}
`;

function ensureDeckStyles() {
  if (typeof document === "undefined" || document.getElementById("place-deck-style")) return;
  const style = document.createElement("style");
  style.id = "place-deck-style";
  style.textContent = DECK_CSS;
  document.head.appendChild(style);
}

interface Fan {
  width: number;
  height: number;
  left: number;
  top: number;
  originX: number;
  originY: number;
}

function fanAngles(n: number, dir: 1 | -1): number[] {
  const step = n > 1 ? Math.min(9, 36 / (n - 1)) : 0;
  return Array.from(
    { length: n },
    (_, i) => (i - (n - 1) / 2) * step * (dir === -1 ? 1 : -1),
  );
}

function computeFan(n: number, w: number, h: number, dir: 1 | -1): Fan {
  const cy = dir * h * 1.7;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const angles = fanAngles(n, dir);
  const corners = [
    [-w / 2, cy - h / 2],
    [w / 2, cy - h / 2],
    [-w / 2, cy + h / 2],
    [w / 2, cy + h / 2],
  ];
  for (const deg of angles) {
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    for (const [px, py] of corners) {
      const x = px * cos - py * sin;
      const y = px * sin + py * cos;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return {
    width: maxX - minX,
    height: maxY - minY,
    left: -w / 2 - minX,
    top: cy - h / 2 - minY,
    originX: w / 2,
    originY: h / 2 - cy,
  };
}

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(Math.max(v, lo), Math.max(lo, hi));

const markLoaded = (img: HTMLImageElement | null) => {
  if (img && img.complete && img.naturalWidth > 0) img.dataset.loaded = "";
};

function PlaceDeck({
  target,
  photos,
  reducedMotion,
  rootRef,
  onHoldOpen,
  onRelease,
  onFocusLeave,
  onOpenPhoto,
}: PlaceDeckProps) {
  useInsertionEffect(ensureDeckStyles, []);

  const [, rerender] = useReducer((x: number) => x + 1, 0);
  const lastRef = useRef<DeckTarget | null>(null);
  const targetRef = useRef(target);
  targetRef.current = target;
  if (target) lastRef.current = target;
  const view = lastRef.current;
  const closing = !target && !!view;

  const [selection, setSelection] = useState<{ id: string; name: string } | null>(null);
  const animsRef = useRef<Animation[]>([]);
  const lastClusterRef = useRef<string | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const fanRef = useRef<HTMLDivElement>(null);
  const activeRef = useRef<number | null>(null);
  const hitRectRef = useRef<DOMRect | null>(null);
  const chipTimerRef = useRef<number | null>(null);

  const cluster = view?.cluster ?? null;

  const places = useMemo(() => {
    if (!cluster) return [];
    return cluster.places
      .map((p) => ({ name: p.name, count: photos?.[p.name]?.length ?? 0 }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [cluster, photos]);

  const selectable = places.filter((p) => p.count > 0);
  const selectedName =
    selection &&
    cluster &&
    selection.id === cluster.id &&
    selectable.some((p) => p.name === selection.name)
      ? selection.name
      : (selectable[0]?.name ?? null);

  const list = selectedName && photos ? photos[selectedName] : undefined;
  const visible = list ? list.slice(0, MAX_CARDS) : [];
  const extra = list ? list.length - visible.length : 0;
  const isCluster = places.length > 1;
  const maxCards = Math.min(
    MAX_CARDS,
    places.reduce((m, p) => Math.max(m, p.count), 0),
  );
  const compact = !!view && view.width < 640;
  const cardW = compact ? 84 : MAP_THUMB_WIDTH;
  const cardH = compact ? 112 : MAP_THUMB_HEIGHT;

  const layout = useMemo(() => {
    if (!view || maxCards === 0) return null;
    const n = maxCards;
    const up = computeFan(n, cardW, cardH, -1);
    const headH = isCluster && places.length > 3 ? 64 : 32;
    const estH = headH + 8 + up.height + GAP;
    const roomAbove = view.y - view.pinRadius - estH - EDGE;
    const roomBelow = view.height - (view.y + view.pinRadius) - estH - EDGE;
    const dir: 1 | -1 =
      roomAbove >= 0 || (roomBelow < 0 && view.y > view.height / 2) ? -1 : 1;
    const fan = dir === -1 ? up : computeFan(n, cardW, cardH, 1);
    const deckW = Math.max(
      fan.width,
      isCluster ? Math.min(320, view.width - EDGE * 2) : 0,
    );
    const x = clamp(view.x - deckW / 2, EDGE, view.width - deckW - EDGE);
    const y = dir === -1 ? view.y - view.pinRadius : view.y + view.pinRadius;
    return { dir, fan, deckW, x, y };
  }, [view, maxCards, cardW, cardH, isCluster, places.length]);

  const dir = layout?.dir ?? -1;
  const animKey =
    view && !closing
      ? `${view.cluster.id}|${selectedName}|${dir}|${visible.length}|${view.x}|${view.y}`
      : null;

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || !animKey || !view) return;
    animsRef.current.forEach((a) => a.cancel());
    animsRef.current = [];
    activeRef.current = null;
    hitRectRef.current = null;

    const clusterChanged = lastClusterRef.current !== view.cluster.id;
    lastClusterRef.current = view.cluster.id;

    const head = root.querySelector<HTMLElement>(".pd-head");
    if (head && clusterChanged) {
      animsRef.current.push(
        head.animate(
          reducedMotion
            ? [{ opacity: 0 }, { opacity: 1 }]
            : [
                { opacity: 0, transform: `translateY(${dir === -1 ? 4 : -4}px)` },
                { opacity: 1, transform: "translateY(0px)" },
              ],
          { duration: reducedMotion ? 80 : 160, easing: "ease-out" },
        ),
      );
    }

    const lift = dir === -1 ? 14 : -14;
    root.querySelectorAll<HTMLElement>(".pd-card").forEach((el, i) => {
      const angle = Number(el.dataset.angle || 0);
      const anim = reducedMotion
        ? el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 80 })
        : el.animate(
            [
              { opacity: 0, transform: `translateY(${lift}px) rotate(0deg) scale(0.72)` },
              { opacity: 1, transform: `translateY(0px) rotate(${angle}deg) scale(1)` },
            ],
            {
              duration: clusterChanged ? 260 : 200,
              delay: i * 18,
              easing: OPEN_EASE,
              fill: "backwards",
            },
          );
      animsRef.current.push(anim);
    });
  }, [animKey]);

  useLayoutEffect(() => {
    if (!closing) return;
    const root = rootRef.current;
    const finish = () => {
      if (targetRef.current) return;
      lastRef.current = null;
      lastClusterRef.current = null;
      rerender();
    };
    if (!root) {
      finish();
      return;
    }
    animsRef.current.forEach((a) => a.cancel());
    const anims: Animation[] = [];
    const lift = dir === -1 ? 8 : -8;
    root.querySelectorAll<HTMLElement>(".pd-card").forEach((el) => {
      const angle = Number(el.dataset.angle || 0);
      anims.push(
        reducedMotion
          ? el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 80, fill: "forwards" })
          : el.animate(
              [
                { opacity: 1, transform: `translateY(0px) rotate(${angle}deg) scale(1)` },
                { opacity: 0, transform: `translateY(${lift}px) rotate(${angle * 0.4}deg) scale(0.86)` },
              ],
              { duration: 140, easing: CLOSE_EASE, fill: "forwards" },
            ),
      );
    });
    const head = root.querySelector<HTMLElement>(".pd-head");
    const caret = root.querySelector<HTMLElement>(".pd-caret");
    for (const el of [head, caret]) {
      if (el) {
        anims.push(
          el.animate([{ opacity: 1 }, { opacity: 0 }], {
            duration: reducedMotion ? 80 : 120,
            fill: "forwards",
          }),
        );
      }
    }
    animsRef.current = anims;
    if (anims.length === 0) {
      finish();
      return;
    }
    Promise.all(anims.map((a) => a.finished)).then(finish, () => {});
  }, [closing]);

  if (!view) return null;

  const handlePointerLeave = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse") onRelease();
  };

  const handleBlur = (e: React.FocusEvent) => {
    const next = e.relatedTarget as Element | null;
    if (next && rootRef.current?.contains(next)) return;
    onFocusLeave(next);
  };

  if (!layout || !list || !selectedName) {
    const names = places.map((p) => p.name).join(" · ");
    return (
      <div
        ref={rootRef}
        className="pd-root pd-tip"
        aria-hidden="true"
        style={{
          transform: `translate3d(${view.x}px, ${view.y - view.pinRadius - 6}px, 0) translate(-50%, -100%)`,
        }}
      >
        <div className="pd-head">
          <div className="pd-label">{names}</div>
        </div>
        <span className="pd-caret" />
      </div>
    );
  }

  const select = (name: string) => {
    if (!cluster) return;
    warmThumbs(photos?.[name]);
    setSelection({ id: cluster.id, name });
  };

  const handleChipKeys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const tabs = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="tab"]'),
    );
    const idx = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (idx === -1) return;
    e.preventDefault();
    const next = tabs[(idx + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
    next.focus();
  };

  const { fan, deckW, x, y } = layout;
  const selectedCount = list.length;
  const angles = fanAngles(visible.length, dir);
  const pivotX = fan.left + fan.originX;
  const pivotY = fan.top + fan.originY;

  const pickCard = (clientX: number, clientY: number, box: DOMRect) => {
    const dx = clientX - (box.left + pivotX);
    const dy = clientY - (box.top + pivotY);
    const deg =
      ((dir === -1 ? Math.atan2(dx, -dy) : Math.atan2(-dx, dy)) * 180) / Math.PI;
    let best = 0;
    for (let i = 1; i < angles.length; i++) {
      if (Math.abs(angles[i] - deg) < Math.abs(angles[best] - deg)) best = i;
    }
    return best;
  };

  const setActive = (index: number | null) => {
    if (activeRef.current === index) return;
    activeRef.current = index;
    const fanEl = fanRef.current;
    fanEl?.querySelector(".pd-card[data-active]")?.removeAttribute("data-active");
    if (hoverTimerRef.current) window.clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = null;
    if (index === null || !fanEl) return;
    fanEl.querySelectorAll(".pd-card")[index]?.setAttribute("data-active", "");
    const photo = visible[index];
    if (photo) hoverTimerRef.current = window.setTimeout(() => warmFull(photo), 80);
  };

  const hitRect = (el: HTMLElement) =>
    (hitRectRef.current ??= el.getBoundingClientRect());

  const clearChipTimer = () => {
    if (chipTimerRef.current !== null) {
      window.clearTimeout(chipTimerRef.current);
      chipTimerRef.current = null;
    }
  };

  return (
    <div
      ref={rootRef}
      className="pd-root"
      data-dir={dir === -1 ? "up" : "down"}
      role="group"
      aria-label={`Photos from ${selectedName}`}
      style={{
        width: deckW,
        transform: `translate3d(${x}px, ${y}px, 0)${dir === -1 ? " translateY(-100%)" : ""}`,
      }}
      onPointerEnter={onHoldOpen}
      onPointerLeave={handlePointerLeave}
      onBlur={handleBlur}
    >
      {isCluster ? (
        <div
          className="pd-head"
          role="tablist"
          aria-label="Places here"
          onKeyDown={handleChipKeys}
        >
          {places.map((p) =>
            p.count > 0 ? (
              <button
                key={p.name}
                type="button"
                role="tab"
                className="pd-chip"
                aria-selected={p.name === selectedName}
                tabIndex={p.name === selectedName ? 0 : -1}
                onPointerEnter={(e) => {
                  if (e.pointerType !== "mouse" || p.name === selectedName) return;
                  clearChipTimer();
                  chipTimerRef.current = window.setTimeout(() => {
                    chipTimerRef.current = null;
                    select(p.name);
                  }, CHIP_DWELL_MS);
                }}
                onPointerLeave={clearChipTimer}
                onFocus={() => select(p.name)}
                onClick={() => {
                  clearChipTimer();
                  select(p.name);
                }}
              >
                {p.name}
                <span className="pd-chip-count">{p.count}</span>
              </button>
            ) : (
              <span key={p.name} className="pd-chip" aria-disabled="true">
                {p.name}
              </span>
            ),
          )}
        </div>
      ) : (
        <div className="pd-head">
          <div className="pd-label">
            {selectedName}
            <span className="pd-label-count">
              {selectedCount} {selectedCount === 1 ? "photo" : "photos"}
            </span>
          </div>
        </div>
      )}

      <div
        ref={fanRef}
        className="pd-fan"
        style={{ width: fan.width, height: fan.height }}
      >
        {visible.map((photo, i) => (
          <button
            key={photo.src}
            type="button"
            className="pd-card"
            data-angle={angles[i]}
            aria-label={`Open photo ${i + 1} of ${selectedCount}: ${photo.title}`}
            style={{
              left: fan.left,
              top: fan.top,
              width: cardW,
              height: cardH,
              zIndex: i,
              transformOrigin: `${fan.originX}px ${fan.originY}px`,
              transform: `translateY(0px) rotate(${angles[i]}deg) scale(1)`,
            }}
            onClick={(e) =>
              onOpenPhoto(selectedName, i, e.currentTarget.querySelector("img"))
            }
          >
            <span className="pd-card-inner" style={{ backgroundColor: photo.color }}>
              <img
                ref={markLoaded}
                className="pd-img"
                src={photo.src}
                srcSet={photo.srcSet || undefined}
                width={cardW}
                height={cardH}
                alt=""
                decoding="async"
                draggable={false}
                onLoad={(e) => {
                  e.currentTarget.dataset.loaded = "";
                }}
              />
              {extra > 0 && i === visible.length - 1 && (
                <span className="pd-more">+{extra}</span>
              )}
            </span>
          </button>
        ))}
        <div
          className="pd-hit"
          aria-hidden="true"
          onPointerMove={(e) => {
            if (e.pointerType !== "mouse") return;
            setActive(pickCard(e.clientX, e.clientY, hitRect(e.currentTarget)));
          }}
          onPointerLeave={() => {
            hitRectRef.current = null;
            setActive(null);
          }}
          onClick={(e) => {
            const i = pickCard(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
            const card = fanRef.current?.querySelectorAll(".pd-card")[i];
            onOpenPhoto(selectedName, i, card?.querySelector("img") ?? null);
          }}
        />
      </div>

      <div className="pd-bridge" />
    </div>
  );
}

export default memo(PlaceDeck);
