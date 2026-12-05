import React, {
  useState,
  useEffect,
  useMemo,
  useRef,
  memo,
  useCallback,
} from "react";
import { createPortal } from "react-dom";
import {
  motion,
  AnimatePresence,
  useIsPresent,
  useReducedMotion,
} from "framer-motion";
import { geoMercator, geoPath } from "d3-geo";
import { feature } from "topojson-client";
import { X, Maximize2 } from "lucide-react";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import {
  bentoCardHoverTransition,
  getBentoCardHoverMotion,
  getBentoCardTapMotion,
} from "./bentoCardMotion";
import useIsLightTheme from "../hooks/useTheme";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { modalKeyFromHash, useHashModalOpen, useModalHistory } from "../hooks/useModalHistory";

const MAP_HISTORY_KEY = "travel-map";
import { lockPageScroll, unlockPageScroll } from "../utils/pageScrollLock";
import { IndiaMapPlaceholder } from "./Placeholder";
import type { VisitedPlace } from "../data/visitedPlaces";
import { isSlowConnection } from "../utils/networkAware";
import {
  isFancyboxOpen,
  loadFancybox,
  openFancyboxGallery,
} from "../utils/fancybox";
import { clusterPins, type PinCluster, type ProjectedPlace } from "./map/clusterPins";
import PlaceDeck, { type DeckTarget } from "./map/PlaceDeck";
import { getCachedMapPhotos, loadMapPhotos, warmThumbs } from "./map/mapPhotos";
import type { MapPhotoIndex } from "./map/mapPhotoTypes";

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export type { VisitedPlace };

interface IndiaMapCardProps {
  visitedPlaces?: VisitedPlace[];
  className?: string;
}

let cachedTopology: any = null;
let topologyInflight: Promise<any> | null = null;

const MAP_LAYOUT_TRANSITION = {
  layout: {
    type: "spring" as const,
    stiffness: 420,
    damping: 38,
    mass: 0.8,
  },
};

const MAP_SHELL_CLASS = "bg-[var(--surface-card)] border-[var(--border-subtle)]";

function IndiaMapModalBackdrop({ onClose }: { onClose: () => void }) {
  const shouldReduceMotion = useReducedMotion();
  const duration = shouldReduceMotion ? 0.08 : 0.22;
  return (
    <motion.div
      className={cn(
        "absolute inset-0 bg-[var(--surface-overlay)]",
        !shouldReduceMotion && "backdrop-blur-sm",
      )}
      style={{ willChange: "opacity" }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration }}
      onClick={onClose}
    />
  );
}

function useSvgScale(
  svgRef: React.RefObject<SVGSVGElement | null>,
  viewBox: string,
  active: boolean,
) {
  const [svgScale, setSvgScale] = useState(1);
  const scaleRef = useRef(1);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (!active || !svgRef.current || !viewBox) return;

    const commitScale = (scale: number) => {
      if (Math.abs(scale - scaleRef.current) < 0.002) return;
      scaleRef.current = scale;
      setSvgScale(scale);
    };

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      const { width, height } = entry.contentRect;
      if (width === 0 || height === 0) return;

      const parts = viewBox.split(" ");
      if (parts.length < 4) return;
      const vbWidth = parseFloat(parts[2]);
      const vbHeight = parseFloat(parts[3]);
      const scale = Math.min(width / vbWidth, height / vbHeight);

      if (!(scale > 0 && isFinite(scale))) return;

      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        commitScale(scale);
      });
    });

    observer.observe(svgRef.current);
    return () => {
      observer.disconnect();
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [viewBox, active, svgRef]);

  return svgScale;
}

type RegionPath = { key: number; d: string };

const IndiaMapRegions = memo(function IndiaMapRegions({
  regionPaths,
  svgScale,
  isLightTheme,
  interactive = false,
}: {
  regionPaths: RegionPath[];
  svgScale: number;
  isLightTheme: boolean;
  interactive?: boolean;
}) {
  return (
    <>
      <g>
        {regionPaths.map(({ key, d }) => (
          <path
            key={`shadow-${key}`}
            d={d}
            strokeWidth={0}
            fill="#000000"
            opacity={isLightTheme ? 0.12 : 0.28}
            transform={`translate(${1.4 / svgScale}, ${2.1 / svgScale})`}
            style={{ filter: `blur(${2.5 / svgScale}px)` }}
          />
        ))}
      </g>
      <g>
        {regionPaths.map(({ key, d }) => (
          <path
            key={`region-${key}`}
            d={d}
            strokeWidth={1 / svgScale}
            className={cn(
              "transition-colors duration-300",
              interactive && !isLightTheme ? "cursor-pointer" : "",
            )}
            fill="var(--surface-raised)"
            stroke="var(--border-strong)"
            style={{
              filter: isLightTheme
                ? "drop-shadow(0px 2px 3px rgba(28,25,23,0.1))"
                : "drop-shadow(0px 2px 3px rgba(0,0,0,0.35))",
            }}
          />
        ))}
      </g>
    </>
  );
});

const PIN_RADIUS_PX = 6;
const WARM_RADIUS_PX = 90;
const DECK_CLOSE_DELAY = 220;

const IndiaMapModalMap = memo(function IndiaMapModalMap({
  loading,
  baseMap,
  regionPaths,
  expandedScale,
  isLightTheme,
  visitedPlaces,
  svgRef,
}: {
  loading: boolean;
  baseMap: {
    pathGenerator: any;
    projection: any;
    viewBox: string;
  };
  regionPaths: RegionPath[];
  expandedScale: number;
  isLightTheme: boolean;
  visitedPlaces: VisitedPlace[];
  svgRef: React.RefObject<SVGSVGElement | null>;
}) {
  const isPresent = useIsPresent();
  const shouldReduceMotion = useReducedMotion();
  const containerRef = useRef<HTMLDivElement>(null);
  const deckRef = useRef<HTMLDivElement>(null);
  const [photos, setPhotos] = useState<MapPhotoIndex | null>(getCachedMapPhotos);
  const [target, setTarget] = useState<DeckTarget | null>(null);
  const targetRef = useRef(target);
  targetRef.current = target;
  const closeTimerRef = useRef<number | null>(null);
  const keyboardOpenRef = useRef(false);
  const suppressFocusOpenRef = useRef(false);
  const pointerTypeRef = useRef("mouse");
  const warmedClustersRef = useRef(new Set<string>());
  const ctmRef = useRef<{ inv: DOMMatrix; at: number; scale: number } | null>(null);
  const moveRafRef = useRef<number | null>(null);
  const lastMoveRef = useRef<{ x: number; y: number } | null>(null);
  const fancyboxWarmRef = useRef(false);
  const slowRef = useRef<boolean | null>(null);

  useEffect(() => {
    if (photos) return;
    let alive = true;
    loadMapPhotos()
      .then((data) => {
        if (alive) setPhotos(data);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const points = useMemo<ProjectedPlace[]>(() => {
    if (!baseMap.projection) return [];
    const out: ProjectedPlace[] = [];
    for (const place of visitedPlaces) {
      const c = baseMap.projection([place.lng, place.lat]);
      if (c) out.push({ place, x: c[0], y: c[1] });
    }
    return out;
  }, [baseMap.projection, visitedPlaces]);

  const clusters = useMemo(
    () => clusterPins(points, expandedScale),
    [points, expandedScale],
  );
  const clustersRef = useRef(clusters);
  clustersRef.current = clusters;
  const scaleRef = useRef(expandedScale);
  scaleRef.current = expandedScale;

  useEffect(() => {
    setTarget(null);
  }, [clusters]);

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const closeDeck = useCallback(() => {
    cancelClose();
    keyboardOpenRef.current = false;
    setTarget(null);
  }, [cancelClose]);

  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      keyboardOpenRef.current = false;
      setTarget(null);
    }, DECK_CLOSE_DELAY);
  }, [cancelClose]);

  useEffect(
    () => () => {
      cancelClose();
      if (moveRafRef.current !== null) cancelAnimationFrame(moveRafRef.current);
    },
    [cancelClose],
  );

  const isSlow = () => {
    if (slowRef.current === null) slowRef.current = isSlowConnection();
    return slowRef.current;
  };

  const warmCluster = useCallback((cluster: PinCluster) => {
    const data = getCachedMapPhotos();
    if (!data || warmedClustersRef.current.has(cluster.id)) return;
    warmedClustersRef.current.add(cluster.id);
    const lists = cluster.places
      .map((p) => data[p.name])
      .filter((list): list is NonNullable<typeof list> => !!list?.length)
      .sort((a, b) => b.length - a.length);
    if (!lists.length) return;
    warmThumbs(lists[0]);
    const rest = lists.slice(1);
    if (!rest.length) return;
    const warmRest = () => rest.forEach((list) => warmThumbs(list));
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(warmRest, { timeout: 600 });
    } else {
      window.setTimeout(warmRest, 300);
    }
  }, []);

  const openDeck = useCallback(
    (cluster: PinCluster, el: SVGElement, viaKeyboard: boolean) => {
      cancelClose();
      keyboardOpenRef.current = viaKeyboard;
      if (targetRef.current?.cluster.id === cluster.id) return;
      const container = containerRef.current;
      if (!container) return;
      const pin = el.getBoundingClientRect();
      const box = container.getBoundingClientRect();
      warmCluster(cluster);
      if (!fancyboxWarmRef.current && getCachedMapPhotos() && !isSlow()) {
        fancyboxWarmRef.current = true;
        const run = () => {
          loadFancybox().catch(() => {
            fancyboxWarmRef.current = false;
          });
        };
        if (typeof requestIdleCallback === "function") {
          requestIdleCallback(run, { timeout: 2000 });
        } else {
          window.setTimeout(run, 200);
        }
      }
      setTarget({
        cluster,
        x: pin.left + pin.width / 2 - box.left,
        y: pin.top + pin.height / 2 - box.top,
        pinRadius: PIN_RADIUS_PX * (cluster.places.length > 1 ? 1.35 : 1) * 1.5,
        width: box.width,
        height: box.height,
        pinEl: el,
      });
    },
    [cancelClose, warmCluster],
  );

  const focusDeck = useCallback(() => {
    requestAnimationFrame(() => {
      deckRef.current
        ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"], .pd-card')
        ?.focus();
    });
  }, []);

  const focusPinQuietly = useCallback((pin: SVGElement | undefined) => {
    if (!pin || !pin.isConnected) return;
    suppressFocusOpenRef.current = true;
    pin.focus({ preventScroll: true });
    suppressFocusOpenRef.current = false;
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !targetRef.current || isFancyboxOpen()) return;
      e.stopPropagation();
      e.preventDefault();
      const pin = targetRef.current.pinEl;
      const focusInDeck = !!deckRef.current?.contains(document.activeElement);
      closeDeck();
      if (focusInDeck) focusPinQuietly(pin);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [closeDeck, focusPinQuietly]);

  const handleFocusLeave = useCallback(
    (next: Element | null) => {
      if (!next) return;
      if (next === targetRef.current?.pinEl) return;
      closeDeck();
    },
    [closeDeck],
  );

  const handleOpenPhoto = useCallback(
    (place: string, index: number, origin: Element | null) => {
      const list = getCachedMapPhotos()?.[place];
      if (!list) return;
      const pinEl = targetRef.current?.pinEl;
      const viaKeyboard = keyboardOpenRef.current;
      openFancyboxGallery(
        list.map((p) => ({
          src: p.full,
          thumb: p.thumb2x,
          caption: p.title,
          width: p.width,
          height: p.height,
        })),
        index,
        {
          origin: (slide) => (slide.index === index ? origin : null),
          onClose: () => {
            if (viaKeyboard) focusPinQuietly(pinEl);
            else (document.activeElement as HTMLElement | null)?.blur();
          },
        },
      ).catch(() => {});
      closeDeck();
    },
    [closeDeck, focusPinQuietly],
  );

  const handleSvgPointerMove = useCallback(
    (e: React.PointerEvent<SVGSVGElement>) => {
      if (e.pointerType !== "mouse") return;
      lastMoveRef.current = { x: e.clientX, y: e.clientY };
      if (moveRafRef.current !== null) return;
      moveRafRef.current = requestAnimationFrame(() => {
        moveRafRef.current = null;
        const pt = lastMoveRef.current;
        const svg = svgRef.current;
        if (!pt || !svg || !getCachedMapPhotos() || isSlow()) return;
        const scale = scaleRef.current;
        const now = performance.now();
        let ctm = ctmRef.current;
        if (!ctm || now - ctm.at > 400 || ctm.scale !== scale) {
          const m = svg.getScreenCTM();
          if (!m) return;
          ctm = ctmRef.current = { inv: m.inverse(), at: now, scale };
        }
        const p = new DOMPoint(pt.x, pt.y).matrixTransform(ctm.inv);
        const limit = WARM_RADIUS_PX / scale;
        const limitSq = limit * limit;
        for (const c of clustersRef.current) {
          if (warmedClustersRef.current.has(c.id)) continue;
          const dx = c.x - p.x;
          const dy = c.y - p.y;
          if (dx * dx + dy * dy < limitSq) warmCluster(c);
        }
      });
    },
    [svgRef, warmCluster],
  );

  if (!isPresent) return null;

  return (
    <motion.div
      ref={containerRef}
      layout={false}
      className="flex-1 w-full h-full relative p-0 sm:p-2 md:p-4"
      initial={
        shouldReduceMotion ? { opacity: 1 } : { opacity: 0, scale: 0.995 }
      }
      animate={{ opacity: 1, scale: 1 }}
      exit={shouldReduceMotion ? { opacity: 1 } : { opacity: 0, scale: 0.995 }}
      transition={{
        opacity: { duration: shouldReduceMotion ? 0.06 : 0.28 },
        scale: {
          duration: shouldReduceMotion ? 0.06 : 0.28,
          ease: [0.2, 0.8, 0.2, 1],
        },
        delay: 0.06,
      }}
    >
      {loading && <IndiaMapPlaceholder label={null} />}
      {!loading && baseMap.pathGenerator && (
        <svg
          ref={svgRef}
          width="100%"
          height="100%"
          viewBox={baseMap.viewBox || "0 0 800 800"}
          preserveAspectRatio="xMidYMid meet"
          className="w-full h-full touch-pan-x touch-pan-y"
          onClick={closeDeck}
          onPointerMove={handleSvgPointerMove}
        >
          <IndiaMapRegions
            regionPaths={regionPaths}
            svgScale={expandedScale}
            isLightTheme={isLightTheme}
            interactive
          />
          <g>
            {clusters.map((cluster) => {
              const isActive = target?.cluster.id === cluster.id;
              const multi = cluster.places.length > 1;
              const baseRadius =
                (PIN_RADIUS_PX * (multi ? 1.35 : 1)) / expandedScale;
              const hoverRadius = baseRadius * 1.5;
              const photoCount = photos
                ? cluster.places.reduce(
                    (sum, p) => sum + (photos[p.name]?.length ?? 0),
                    0,
                  )
                : 0;
              const names = cluster.places.map((p) => p.name).join(", ");
              const label =
                (multi ? `${names} – ${cluster.places.length} places` : names) +
                (photoCount
                  ? `, ${photoCount} ${photoCount === 1 ? "photo" : "photos"}`
                  : "");

              return (
                <g key={cluster.id}>
                  <circle
                    cx={cluster.x}
                    cy={cluster.y}
                    r={cluster.hitRadius}
                    className="fill-transparent cursor-pointer pointer-events-auto"
                    tabIndex={0}
                    role="button"
                    aria-label={label}
                    aria-expanded={photoCount ? isActive : undefined}
                    onFocus={(e) => {
                      if (suppressFocusOpenRef.current) return;
                      if (!e.currentTarget.matches(":focus-visible")) return;
                      openDeck(cluster, e.currentTarget, true);
                    }}
                    onBlur={(e) => {
                      const next = e.relatedTarget as Element | null;
                      if (next && deckRef.current?.contains(next)) return;
                      if (
                        keyboardOpenRef.current &&
                        targetRef.current?.cluster.id === cluster.id
                      ) {
                        closeDeck();
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" && e.key !== " ") return;
                      e.preventDefault();
                      if (targetRef.current?.cluster.id !== cluster.id) {
                        openDeck(cluster, e.currentTarget, true);
                      }
                      focusDeck();
                    }}
                    onPointerDown={(e) => {
                      pointerTypeRef.current = e.pointerType;
                    }}
                    onPointerEnter={(e) => {
                      if (e.pointerType === "mouse") {
                        openDeck(cluster, e.currentTarget, false);
                      }
                    }}
                    onPointerLeave={(e) => {
                      if (e.pointerType === "mouse") scheduleClose();
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      const isOpen = targetRef.current?.cluster.id === cluster.id;
                      if (pointerTypeRef.current === "mouse") {
                        if (!isOpen) openDeck(cluster, e.currentTarget, false);
                        return;
                      }
                      if (isOpen) closeDeck();
                      else openDeck(cluster, e.currentTarget, false);
                    }}
                  />
                  <g
                    transform={`translate(${cluster.x}, ${cluster.y})`}
                    pointerEvents="none"
                  >
                    <circle
                      r={baseRadius}
                      fill="var(--accent)"
                      className="opacity-30 animate-ping pointer-events-none"
                    />
                    <circle
                      r={isActive ? hoverRadius : baseRadius}
                      fill="var(--accent)"
                      className="transition-all duration-300 pointer-events-none"
                    />
                    {isActive && (
                      <circle
                        r={hoverRadius + 2}
                        stroke="var(--accent)"
                        className="fill-none stroke-2 pointer-events-none"
                      />
                    )}
                    {multi && (
                      <text
                        textAnchor="middle"
                        dominantBaseline="central"
                        fill="var(--accent-contrast)"
                        fontSize={9.5 / expandedScale}
                        fontWeight={700}
                        className="pointer-events-none select-none"
                      >
                        {cluster.places.length}
                      </text>
                    )}
                  </g>
                </g>
              );
            })}
          </g>
        </svg>
      )}
      {!loading && baseMap.pathGenerator && (
        <PlaceDeck
          target={target}
          photos={photos}
          reducedMotion={!!shouldReduceMotion}
          rootRef={deckRef}
          onHoldOpen={cancelClose}
          onRelease={scheduleClose}
          onFocusLeave={handleFocusLeave}
          onOpenPhoto={handleOpenPhoto}
        />
      )}
    </motion.div>
  );
});

const SESSION_CACHE_KEY = "nikshaan_india_topo_v1";

function readSessionTopology(): any {
  if (cachedTopology) return cachedTopology;
  if (typeof window !== "undefined") {
    try {
      const stored = window.sessionStorage?.getItem(SESSION_CACHE_KEY);
      if (stored) {
        cachedTopology = JSON.parse(stored);
        return cachedTopology;
      }
    } catch {}
  }
  return null;
}

async function loadIndiaTopology(): Promise<any> {
  const existing = readSessionTopology();
  if (existing) return existing;
  if (topologyInflight) return topologyInflight;
  topologyInflight = (async () => {
    const response = await fetch("/india-topo.json");
    if (!response.ok) throw new Error("Failed to load map data");
    const data = await response.json();
    cachedTopology = data;
    if (typeof window !== "undefined") {
      try {
        window.sessionStorage?.setItem(SESSION_CACHE_KEY, JSON.stringify(data));
      } catch {}
    }
    return data;
  })();
  try {
    return await topologyInflight;
  } finally {
    topologyInflight = null;
  }
}

const IndiaMapCard: React.FC<IndiaMapCardProps> = ({
  visitedPlaces = [],
  className,
}) => {
  const [portalVisible, setPortalVisible] = useState(false);
  const [layoutLock, setLayoutLock] = useState(false);
  const [topology, setTopology] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  const fetchTopology = useCallback(async () => {
    setLoadFailed(false);
    setLoading(true);
    try {
      const data = await loadIndiaTopology();
      setTopology(data);
    } catch {
      setTopology(null);
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  const isLightTheme = useIsLightTheme();
  const shouldReduceMotion = useReducedMotion();
  const trapRef = useFocusTrap(portalVisible);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (topology) {
      setLoading(false);
      return;
    }

    fetchTopology();
  }, [topology]);

  const handleClose = useCallback(() => {
    setPortalVisible(false);
  }, []);

  const prefetchMapPhotos = useCallback(() => {
    loadMapPhotos().catch(() => {});
  }, []);

  useModalHistory(MAP_HISTORY_KEY, portalVisible, handleClose);
  const deepLinkRef = useRef(false);
  const [deepLinkTick, setDeepLinkTick] = useState(0);
  useEffect(() => {
    deepLinkRef.current = modalKeyFromHash() === MAP_HISTORY_KEY;
  }, []);
  useHashModalOpen((key) => {
    if (key !== MAP_HISTORY_KEY) return;
    deepLinkRef.current = true;
    setDeepLinkTick((t) => t + 1);
  });

  const handleExitComplete = useCallback(() => {
    setLayoutLock(false);
  }, []);

  useEffect(() => {
    if (!layoutLock) {
      unlockPageScroll();
      return;
    }

    let scrollbarRaf = 0;
    scrollbarRaf = requestAnimationFrame(lockPageScroll);

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.code === "Escape") {
        if (isFancyboxOpen()) return;
        handleClose();
      }
    };

    window.addEventListener("keydown", handleEscape);
    return () => {
      cancelAnimationFrame(scrollbarRaf);
      window.removeEventListener("keydown", handleEscape);
      unlockPageScroll();
    };
  }, [layoutLock, handleClose]);

  const baseMap = useMemo(() => {
    if (!topology || !topology.objects) {
      return {
        pathGenerator: null as any,
        projection: null as any,
        features: [] as any[],
        viewBox: "0 0 800 800",
      };
    }

    const objectNames = Object.keys(topology.objects);
    if (!objectNames.length) {
      return {
        pathGenerator: null as any,
        projection: null as any,
        features: [] as any[],
        viewBox: "0 0 800 800",
      };
    }

    const pickBestObjectKey = () => {
      const lower = objectNames.map((k) => k.toLowerCase());
      const preferred = [
        /states?/,
        /admin/,
        /adm/,
        /india/,
        /subunits?/,
        /districts?/,
        /geometr(?:y|ies)/,
      ];

      for (const rx of preferred) {
        const idx = lower.findIndex((k) => rx.test(k));
        if (idx !== -1) return objectNames[idx];
      }

      return objectNames[0];
    };

    const objectKey = pickBestObjectKey();
    const featureCollection = feature(
      topology,
      topology.objects[objectKey],
    ) as any;
    const features = Array.isArray(featureCollection?.features)
      ? featureCollection.features
      : [];

    const proj = geoMercator();
    proj.fitSize([1000, 1000], featureCollection);

    const pathGen = geoPath().projection(proj);
    const bounds = pathGen.bounds(featureCollection);
    const minX = bounds[0][0];
    const minY = bounds[0][1];
    const width = bounds[1][0] - minX;
    const height = bounds[1][1] - minY;

    const safeViewBox =
      isFinite(minX) &&
      isFinite(minY) &&
      isFinite(width) &&
      isFinite(height) &&
      width > 0 &&
      height > 0
        ? `${minX} ${minY} ${width} ${height}`
        : "0 0 800 800";

    return {
      pathGenerator: pathGen,
      projection: proj,
      features,
      viewBox: safeViewBox,
    };
  }, [topology]);

  const regionPaths = useMemo<RegionPath[]>(() => {
    if (!baseMap.pathGenerator || !baseMap.features.length) return [];
    return baseMap.features.map((feature: any, i: number) => ({
      key: i,
      d: baseMap.pathGenerator(feature) as string,
    }));
  }, [baseMap.pathGenerator, baseMap.features]);

  const collapsedSvgRef = useRef<SVGSVGElement>(null);
  const expandedSvgRef = useRef<SVGSVGElement>(null);
  const collapsedScale = useSvgScale(
    collapsedSvgRef,
    baseMap.viewBox,
    !portalVisible,
  );
  const expandedScale = useSvgScale(
    expandedSvgRef,
    baseMap.viewBox,
    portalVisible,
  );

  const isHoverable = !portalVisible && !layoutLock;

  const handleCardClick = () => {
    if (!baseMap.pathGenerator) {
      if (loadFailed && !loading) void fetchTopology();
      return;
    }
    if (!portalVisible) {
      prefetchMapPhotos();
      setLayoutLock(true);
      setPortalVisible(true);
    }
  };

  useEffect(() => {
    if (!deepLinkRef.current || !baseMap.pathGenerator || portalVisible) return;
    deepLinkRef.current = false;
    prefetchMapPhotos();
    setLayoutLock(true);
    setPortalVisible(true);
  }, [baseMap.pathGenerator, portalVisible, prefetchMapPhotos, deepLinkTick]);

  const handleCardKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
      e.preventDefault();
      handleCardClick();
    }
  };

  return (
    <>
      <div
        className={cn("h-full w-full", className)}
        suppressHydrationWarning
      >
        <motion.div
          layoutId="india-map-card"
          data-bento-shell=""
          data-bento-frozen={layoutLock ? "" : undefined}
          role="button"
          tabIndex={0}
          aria-label={
            loadFailed
              ? "Travels - map couldn't load, activate to retry"
              : `Travels - open map, ${visitedPlaces.length} cities visited`
          }
          onKeyDown={handleCardKeyDown}
          onPointerEnter={prefetchMapPhotos}
          onFocus={prefetchMapPhotos}
          className={cn(
            "relative h-full w-full rounded-[var(--radius-card)] border overflow-hidden bento-card group cursor-pointer",
            MAP_SHELL_CLASS,
            portalVisible
              ? "opacity-0 pointer-events-none select-none"
              : "opacity-100",
          )}
          style={{
            transformOrigin: "center center",
            willChange: portalVisible || layoutLock ? "transform" : undefined,
            contain:
              portalVisible || layoutLock ? "layout style paint" : undefined,
          }}
          initial={false}
          whileHover={
            isHoverable ? getBentoCardHoverMotion({ compact: true }) : undefined
          }
          whileTap={
            isHoverable ? getBentoCardTapMotion({ compact: true }) : undefined
          }
          transition={
            layoutLock ? MAP_LAYOUT_TRANSITION : bentoCardHoverTransition
          }
          onClick={handleCardClick}
        >
          {loading && <IndiaMapPlaceholder />}

          {!loading && loadFailed && (
            <div className="absolute inset-0 p-4 flex flex-col">
              <span className="type-bento-eyebrow text-[var(--text-tertiary)]">
                Travels
              </span>
              <div className="flex flex-1 flex-col items-center justify-center text-center text-[var(--text-tertiary)]">
                <p className="type-body-sm">Couldn't load the map right now.</p>
                <p className="type-caption mt-1">Tap to try again</p>
              </div>
            </div>
          )}

          {!loading && baseMap.pathGenerator && (
            <motion.div
              layout={false}
              className="absolute inset-0 w-full h-full p-4 flex flex-col items-center justify-center pointer-events-none"
            >
              <div className="absolute top-4 left-4 z-10">
                <span className="type-bento-eyebrow text-[var(--text-tertiary)]">
                  Travels
                </span>
              </div>

              <div className="absolute top-4 right-4 z-10 opacity-60 group-hover:opacity-100 transition-opacity">
                <Maximize2 className="w-4 h-4 text-[var(--text-tertiary)]" />
              </div>

              <svg
                ref={collapsedSvgRef}
                width="100%"
                height="100%"
                viewBox={baseMap.viewBox || "0 0 800 800"}
                preserveAspectRatio="xMidYMid meet"
                className="overflow-visible"
              >
                <IndiaMapRegions
                  regionPaths={regionPaths}
                  svgScale={collapsedScale}
                  isLightTheme={isLightTheme}
                />
                <g>
                  {visitedPlaces.map((place, i) => {
                    const coords = baseMap.projection!([place.lng, place.lat]);
                    if (!coords) return null;
                    return (
                      <g
                        key={i}
                        transform={`translate(${coords[0]}, ${coords[1]})`}
                      >
                        <circle r={7} fill="var(--accent)" />
                        <circle
                          r={7}
                          fill="var(--accent)"
                          className="animate-ping opacity-75"
                          style={{
                            willChange: "transform, opacity",
                            backfaceVisibility: "hidden",
                          }}
                        />
                      </g>
                    );
                  })}
                </g>
              </svg>
            </motion.div>
          )}
        </motion.div>
      </div>

      {mounted &&
        createPortal(
          <AnimatePresence mode="popLayout" onExitComplete={handleExitComplete}>
            {portalVisible && (
              <motion.div
                key="india-map-modal"
                className="fixed inset-0 z-[9999] flex items-center justify-center p-2 sm:p-4 md:p-10 bg-white/0"
                initial={
                  shouldReduceMotion
                    ? { opacity: 0.99 }
                    : { opacity: 0, scale: 0.995 }
                }
                animate={
                  shouldReduceMotion ? { opacity: 1 } : { opacity: 1, scale: 1 }
                }
                exit={
                  shouldReduceMotion
                    ? { opacity: 0.99 }
                    : { opacity: 0, scale: 0.995 }
                }
                transition={{
                  opacity: { duration: shouldReduceMotion ? 0.06 : 0.22 },
                  scale: {
                    duration: shouldReduceMotion ? 0.06 : 0.28,
                    ease: [0.2, 0.8, 0.2, 1],
                  },
                }}
              >
                <IndiaMapModalBackdrop onClose={handleClose} />

                <motion.div
                  ref={trapRef as any}
                  layoutId="india-map-card"
                  data-bento-shell=""
                  data-bento-frozen=""
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="india-map-title"
                  className={cn(
                    "relative w-full h-full max-w-6xl max-h-[95vh] md:max-h-[90vh] rounded-[1.5rem] overflow-hidden shadow-2xl flex flex-col bento-card border",
                    MAP_SHELL_CLASS,
                  )}
                  style={{
                    willChange: "transform",
                    contain: "layout style paint",
                  }}
                  transition={MAP_LAYOUT_TRANSITION}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="absolute top-4 right-4 md:top-6 md:right-6 z-20 flex gap-2">
                    <button
                      data-autofocus
                      onClick={handleClose}
                      aria-label="Close map view"
                      className="p-2 cursor-pointer rounded-full bg-[var(--surface-raised)] hover:bg-[var(--border-subtle)] transition-colors"
                    >
                      <X
                        className="w-5 h-5 text-[var(--text-primary)] cursor-pointer"
                        aria-hidden="true"
                      />
                    </button>
                  </div>

                  <div className="absolute top-4 left-4 md:top-6 md:left-6 z-20 pointer-events-none">
                    <h3 id="india-map-title" className="type-map-heading text-[var(--text-primary)]">
                      India
                    </h3>
                    <p className="type-body-sm text-[var(--text-tertiary)]">
                      {visitedPlaces.length} Cities Visited
                    </p>
                  </div>

                  <IndiaMapModalMap
                    loading={loading}
                    baseMap={baseMap}
                    regionPaths={regionPaths}
                    expandedScale={expandedScale}
                    isLightTheme={isLightTheme}
                    visitedPlaces={visitedPlaces}
                    svgRef={expandedSvgRef}
                  />
                </motion.div>

              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        )}
    </>
  );
};

export default IndiaMapCard;
