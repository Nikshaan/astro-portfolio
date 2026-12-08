import { keepAlive, logApiError } from "../../lib/apiResponse";
import { createMusicRoute } from "../../lib/musicRoute";
import {
  artistMbid,
  dailyBuckets,
  fetchWithRetry,
  istDayStartSec,
  listeningStreak,
  LISTENBRAINZ_API,
  spotifyAvailable,
  spotifyGet,
  topArtists,
  SECONDS_PER_DAY,
  type MusicSource,
  type Timeline,
} from "../../lib/musicTimeline";

export const prerender = false;

interface ArtistInfo {
  name: string;
  count: string;
}

interface DailyScrobble {
  name: string;
  scrobbles: number;
}

export interface GenreEntry {
  genre: string;
  count: number;
}

interface MusicStatsResult {
  weeklyScrobbles: DailyScrobble[];
  upperStatsArray: number[];
  artistsInfo: ArtistInfo[];
  topArtistImageUrl: string;
  topArtistName: string;
  listeningStreak: number;
  genreData: GenreEntry[];
}

const LOOKUP_CACHE_MS = 6 * 60 * 60 * 1000;
const LOOKUP_CACHE_MAX_ENTRIES = 256;
const LOOKUP_BUDGET_MS = 3000;
const LOOKUP_TIMEOUT_MS = 2500;
const LOOKUP_FAILURE_BACKOFF_MS = 60_000;
const TOP_ARTIST_COUNT = 5;
const TOP_TAGS_PER_ARTIST = 3;
const TOP_GENRES = 5;

const tagCache = new Map<string, { tags: GenreEntry[]; timestamp: number }>();
const imageCache = new Map<string, { url: string; timestamp: number }>();
let tagsBlockedUntil = 0;

function remember<V>(cache: Map<string, V>, key: string, value: V): void {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > LOOKUP_CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

function withinBudget<T>(task: Promise<T>, fallback: () => T): Promise<T> {
  keepAlive(task);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback()), LOOKUP_BUDGET_MS);
  });
  return Promise.race([task, budget]).finally(() => clearTimeout(timer));
}

interface RawTag {
  tag?: unknown;
  count?: unknown;
  genre_mbid?: unknown;
}

function pickTags(raw: unknown): GenreEntry[] {
  const list = (Array.isArray(raw) ? raw : []) as RawTag[];
  return list
    .filter(
      (t) =>
        t?.genre_mbid &&
        typeof t?.tag === "string" &&
        t.tag.trim() !== "" &&
        Number(t?.count) > 0,
    )
    .sort((a, b) => Number(b.count) - Number(a.count))
    .slice(0, TOP_TAGS_PER_ARTIST)
    .map((t) => ({
      genre: String(t.tag).trim().toLowerCase(),
      count: Number(t.count),
    }));
}

async function refreshArtistTags(mbids: string[], token: string): Promise<void> {
  const now = Date.now();
  const missing = mbids.filter((id) => {
    const hit = tagCache.get(id);
    return !hit || now - hit.timestamp >= LOOKUP_CACHE_MS;
  });
  if (!missing.length || now < tagsBlockedUntil) return;

  try {
    const res = await fetchWithRetry(
      `${LISTENBRAINZ_API}/metadata/artist/?artist_mbids=${missing
        .map(encodeURIComponent)
        .join(",")}&inc=tag`,
      token,
      { timeoutMs: LOOKUP_TIMEOUT_MS, retries: 1 },
    );
    const json = await res.json();
    const list = (Array.isArray(json) ? json : []) as {
      artist_mbid?: unknown;
      tag?: { artist?: unknown };
    }[];
    const found = new Map<string, GenreEntry[]>();
    for (const item of list) {
      const id = String(item?.artist_mbid ?? "");
      if (id) found.set(id, pickTags(item?.tag?.artist));
    }
    for (const id of missing) {
      remember(tagCache, id, { tags: found.get(id) ?? [], timestamp: now });
    }
  } catch (error) {
    tagsBlockedUntil = Date.now() + LOOKUP_FAILURE_BACKOFF_MS;
    logApiError("music-stats", "metadata/artist", error);
  }
}

function aggregateGenres(artists: ArtistInfo[], ids: string[]): GenreEntry[] {
  const aggregated = new Map<string, number>();
  artists.forEach((artist, i) => {
    const tags = ids[i] ? (tagCache.get(ids[i])?.tags ?? []) : [];
    const tagTotal = tags.reduce((sum, t) => sum + t.count, 0);
    if (tagTotal <= 0) return;
    const plays = parseInt(artist.count, 10) || 0;
    for (const t of tags) {
      const weight = (t.count / tagTotal) * plays;
      aggregated.set(t.genre, (aggregated.get(t.genre) ?? 0) + weight);
    }
  });

  return [...aggregated.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_GENRES)
    .map(([genre, count]) => ({ genre, count: Math.round(count * 100) / 100 }));
}

function genreData(artists: ArtistInfo[], token: string): Promise<GenreEntry[]> {
  const ids = artists.map((a) => artistMbid(a.name) ?? "");
  const lookup = refreshArtistTags([...new Set(ids.filter(Boolean))], token);
  return withinBudget(
    lookup.then(() => aggregateGenres(artists, ids)),
    () => aggregateGenres(artists, ids),
  );
}

async function lookupArtistImage(artistName: string, source: MusicSource): Promise<string> {
  const key = artistName.toLowerCase();
  const hit = imageCache.get(key);
  if (!source.spotify || !spotifyAvailable()) return hit?.url ?? "";

  try {
    const json = (await spotifyGet(
      source.spotify,
      `/search?q=${encodeURIComponent(artistName)}&type=artist&limit=1`,
    )) as { artists?: { items?: { name?: string; images?: { url?: string }[] }[] } };
    const item = json?.artists?.items?.[0];
    const url =
      item?.name?.toLowerCase() === key ? (item.images?.[0]?.url ?? "") : "";
    remember(imageCache, key, { url, timestamp: Date.now() });
    return url;
  } catch (error) {
    logApiError("music-stats", "spotify-image", error);
    return hit?.url ?? "";
  }
}

function artistImage(artistName: string, source: MusicSource): Promise<string> {
  if (!artistName) return Promise.resolve("");
  const hit = imageCache.get(artistName.toLowerCase());
  if (hit && Date.now() - hit.timestamp < LOOKUP_CACHE_MS) return Promise.resolve(hit.url);
  return withinBudget(lookupArtistImage(artistName, source), () => hit?.url ?? "");
}

async function buildStats(
  timeline: Timeline,
  source: MusicSource,
): Promise<MusicStatsResult> {
  const nowMs = Date.now();
  const weekAgo = istDayStartSec(nowMs) - 6 * SECONDS_PER_DAY;

  const artistsInfo: ArtistInfo[] = topArtists(
    timeline,
    weekAgo,
    TOP_ARTIST_COUNT,
  ).map((a) => ({ name: a.name, count: String(a.plays) }));
  const topArtistName = artistsInfo[0]?.name ?? "";

  const [genres, topArtistImageUrl] = await Promise.all([
    genreData(artistsInfo, source.token),
    artistImage(topArtistName, source),
  ]);

  return {
    weeklyScrobbles: dailyBuckets(timeline, 7, nowMs),
    upperStatsArray: timeline.totals,
    artistsInfo,
    topArtistImageUrl,
    topArtistName,
    listeningStreak: listeningStreak(timeline, nowMs),
    genreData: genres,
  };
}

export const GET = createMusicRoute("music-stats", buildStats);
