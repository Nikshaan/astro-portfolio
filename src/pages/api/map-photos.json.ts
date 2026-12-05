import type { APIRoute } from "astro";
import { getImage } from "astro:assets";
import path from "node:path";
import sharp from "sharp";
import { photoTitles } from "../../data/photoTitles";
import { photoOrderRank } from "../../data/photoOrder";
import { placePhotos } from "../../data/placePhotos";
import { VISITED_PLACES } from "../../data/visitedPlaces";
import { MAP_THUMB_HEIGHT, MAP_THUMB_WIDTH } from "../../components/map/mapPhotoTypes";
import type { MapPhoto, MapPhotoIndex } from "../../components/map/mapPhotoTypes";

export const prerender = true;

interface PhotoModule {
  default: ImageMetadata;
}

const toHex = (n: number) => Math.round(n).toString(16).padStart(2, "0");

async function dominantColor(photoNumber: number): Promise<string> {
  const file = path.join(process.cwd(), "src/data/photos", `photo${photoNumber}.webp`);
  const { dominant } = await sharp(file).stats();
  return `#${toHex(dominant.r)}${toHex(dominant.g)}${toHex(dominant.b)}`;
}

export const GET: APIRoute = async () => {
  const photoModules = import.meta.glob<PhotoModule>(
    "../../data/photos/photo*.webp",
    { eager: true },
  );

  const byNumber = new Map<number, ImageMetadata>();
  for (const [file, mod] of Object.entries(photoModules)) {
    const n = parseInt(file.match(/photo(\d+)/)?.[1] || "0");
    if (mod.default) byNumber.set(n, mod.default);
  }

  const knownPlaces = new Set(VISITED_PLACES.map((p) => p.name));
  const seen = new Set<number>();

  for (const [place, numbers] of Object.entries(placePhotos)) {
    if (!knownPlaces.has(place)) {
      throw new Error(`placePhotos: "${place}" is not a visited place`);
    }
    for (const n of numbers) {
      if (!byNumber.has(n)) throw new Error(`placePhotos: photo${n}.webp missing`);
      if (seen.has(n)) throw new Error(`placePhotos: photo${n} assigned twice`);
      seen.add(n);
    }
  }

  const index: MapPhotoIndex = {};

  await Promise.all(
    Object.entries(placePhotos).map(async ([place, numbers]) => {
      const ordered = [...numbers].sort(
        (a, b) => photoOrderRank(a) - photoOrderRank(b),
      );
      index[place] = await Promise.all(
        ordered.map(async (n): Promise<MapPhoto> => {
          const src = byNumber.get(n)!;
          const [thumb, full, color] = await Promise.all([
            getImage({
              src,
              width: MAP_THUMB_WIDTH,
              height: MAP_THUMB_HEIGHT,
              fit: "cover",
              densities: [1, 2],
              quality: 72,
              format: "webp",
            }),
            getImage({ src, width: 1200, quality: 85, format: "webp" }),
            dominantColor(n),
          ]);
          const values = thumb.srcSet?.values ?? [];
          const thumb2x =
            values.find((v) => v.descriptor === "2x")?.url ?? thumb.src;
          const title = photoTitles[n] || `Photo ${n}`;
          return {
            src: thumb.src,
            srcSet: thumb.srcSet?.attribute ?? "",
            thumb2x,
            full: full.src,
            width: Number(full.attributes.width),
            height: Number(full.attributes.height),
            title,
            color,
          };
        }),
      );
    }),
  );

  return new Response(JSON.stringify(index), {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, s-maxage=86400, stale-while-revalidate=604800",
    },
  });
};
