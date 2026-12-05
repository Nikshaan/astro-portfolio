import type { MapPhoto, MapPhotoIndex } from "./mapPhotoTypes";

let cache: MapPhotoIndex | null = null;
let inflight: Promise<MapPhotoIndex> | null = null;
const warmed = new Map<string, HTMLImageElement>();

export function getCachedMapPhotos(): MapPhotoIndex | null {
  return cache;
}

export function loadMapPhotos(): Promise<MapPhotoIndex> {
  if (cache) return Promise.resolve(cache);
  if (inflight) return inflight;
  inflight = fetch("/api/map-photos.json")
    .then((res) => {
      if (!res.ok) throw new Error("map photos unavailable");
      return res.json() as Promise<MapPhotoIndex>;
    })
    .then((data) => {
      cache = data;
      return data;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

function warm(key: string, setup: (img: HTMLImageElement) => void) {
  if (warmed.has(key) || typeof Image === "undefined") return;
  const img = new Image();
  img.decoding = "async";
  setup(img);
  warmed.set(key, img);
  if (typeof img.decode === "function") img.decode().catch(() => {});
}

export function warmThumbs(photos: MapPhoto[] | undefined, limit = 5): void {
  if (!photos) return;
  for (let i = 0; i < Math.min(limit, photos.length); i++) {
    const p = photos[i];
    warm(p.src, (img) => {
      if (p.srcSet) img.srcset = p.srcSet;
      img.src = p.src;
    });
  }
}

export function warmFull(photo: MapPhoto): void {
  warm(photo.full, (img) => {
    img.src = photo.full;
  });
}

export function isThumbWarm(src: string): boolean {
  const img = warmed.get(src);
  return !!img && img.complete && img.naturalWidth > 0;
}
