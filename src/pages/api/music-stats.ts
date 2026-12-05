import type { APIRoute } from "astro";
import {
  LISTENBRAINZ_TOKEN,
  LISTENBRAINZ_USERNAME,
  SPOTIFY_CLIENT_ID,
  SPOTIFY_CLIENT_SECRET,
} from "astro:env/server";
import { jsonResponse, keepAlive, logApiError } from "../../lib/apiResponse";
import { ROUTE_CACHE_MS, USER_STATS_TTL_MS } from "../../lib/freshness";
import {
  artistMbid,
  dailyBuckets,
  effectiveFetchedAt,
  fetchWithRetry,
  getTimeline,
  istDayStartSec,
  listeningStreak,
  LISTENBRAINZ_API,
  peekTimeline,
  topArtists,
  SECONDS_PER_DAY,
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

const SERVER_CACHE_MS = ROUTE_CACHE_MS;
const LOOKUP_CACHE_MS = 6 * 60 * 60 * 1000;
const TOTALS_TTL_MS = 60 * 60 * 1000;
const TOP_ARTIST_COUNT = 5;
const TOP_TAGS_PER_ARTIST = 3;

const STAT_TOTALS = [
  ["recordings", "total_recording_count"],
  ["artists", "total_artist_count"],
  ["release-groups", "total_release_group_count"],
] as const;

let cache: {
  data: MusicStatsResult;
  timestamp: number;
  fetchedAt: number;
} | null = null;
let userStats: { value: number[]; countAt: number; totalsAt: number } = {
  value: [0, 0, 0, 0],
  countAt: 0,
  totalsAt: 0,
};
const tagCache = new Map<string, { tags: GenreEntry[]; timestamp: number }>();
const imageCache = new Map<string, { url: string; timestamp: number }>();
let spotifyToken: { value: string; expiresAt: number } | null = null;

function respond(
  data: unknown,
  cacheStatus: string,
  fetchedAt: number,
  status = 200,
) {
  const cdn =
    cacheStatus === "STALE" || cacheStatus === "FALLBACK" ? "stale" : "music";
  return jsonResponse(data, { status, cacheStatus, fetchedAt, cdn });
}

function userPath(username: string): string {
  return `${LISTENBRAINZ_API}/user/${encodeURIComponent(username)}`;
}

async function fetchListenCount(
  username: string,
  token: string,
): Promise<number | null> {
  const res = await fetchWithRetry(`${userPath(username)}/listen-count`, token);
  const json = await res.json();
  const count = Number(json?.payload?.count);
  return Number.isFinite(count) ? count : null;
}

async function fetchStatTotal(
  username: string,
  token: string,
  entity: string,
  field: string,
): Promise<number | null> {
  const res = await fetchWithRetry(
    `${LISTENBRAINZ_API}/stats/user/${encodeURIComponent(username)}/${entity}?range=all_time&count=1`,
    token,
  );
  if (res.status === 204) return null;
  const json = await res.json();
  const total = Number(json?.payload?.[field]);
  return Number.isFinite(total) ? total : null;
}

async function settle(
  stage: string,
  task: Promise<number | null>,
): Promise<number | null | undefined> {
  try {
    return await task;
  } catch (error) {
    logApiError("music-stats", stage, error);
    return undefined;
  }
}

async function fetchUserStats(
  username: string,
  token: string,
): Promise<number[]> {
  const now = Date.now();
  const needCount = now - userStats.countAt >= USER_STATS_TTL_MS;
  const needTotals = now - userStats.totalsAt >= TOTALS_TTL_MS;
  if (!needCount && !needTotals) return userStats.value;

  const [count, ...totals] = await Promise.all([
    needCount
      ? settle("listen-count", fetchListenCount(username, token))
      : Promise.resolve(undefined),
    ...STAT_TOTALS.map(([entity, field]) =>
      needTotals
        ? settle(`stats/${entity}`, fetchStatTotal(username, token, entity, field))
        : Promise.resolve(undefined),
    ),
  ]);

  const value = [...userStats.value];
  if (typeof count === "number") value[0] = count;
  totals.forEach((total, i) => {
    if (typeof total === "number") value[i + 1] = total;
  });

  userStats = {
    value,
    countAt: typeof count === "number" ? now : userStats.countAt,
    totalsAt:
      needTotals && totals.every((t) => t !== undefined)
        ? now
        : userStats.totalsAt,
  };
  return value;
}

interface RawTag {
  tag?: unknown;
  count?: unknown;
  genre_mbid?: unknown;
}

function pickTags(raw: unknown): GenreEntry[] {
  const list = (Array.isArray(raw) ? raw : []) as RawTag[];
  const genres = list.filter(
    (t) =>
      t?.genre_mbid &&
      typeof t?.tag === "string" &&
      t.tag.trim() !== "" &&
      Number(t?.count) > 0,
  );
  return [...genres]
    .sort((a, b) => Number(b.count) - Number(a.count))
    .slice(0, TOP_TAGS_PER_ARTIST)
    .map((t) => ({
      genre: String(t.tag).trim().toLowerCase(),
      count: Number(t.count),
    }));
}

async function loadArtistTags(
  mbids: string[],
  token: string,
): Promise<Map<string, GenreEntry[]>> {
  const now = Date.now();
  const missing = mbids.filter((id) => {
    const hit = tagCache.get(id);
    return !hit || now - hit.timestamp >= LOOKUP_CACHE_MS;
  });

  if (missing.length) {
    try {
      const res = await fetchWithRetry(
        `${LISTENBRAINZ_API}/metadata/artist/?artist_mbids=${missing
          .map(encodeURIComponent)
          .join(",")}&inc=tag`,
        token,
      );
      const json = await res.json();
      const list = (Array.isArray(json) ? json : []) as {
        artist_mbid?: unknown;
        tag?: { artist?: unknown };
      }[];
      const seen = new Set<string>();
      for (const item of list) {
        const id = String(item?.artist_mbid ?? "");
        if (!id) continue;
        tagCache.set(id, { tags: pickTags(item?.tag?.artist), timestamp: now });
        seen.add(id);
      }
      for (const id of missing) {
        if (!seen.has(id)) tagCache.set(id, { tags: [], timestamp: now });
      }
    } catch (error) {
      logApiError("music-stats", "metadata/artist", error);
    }
  }

  return new Map(mbids.map((id) => [id, tagCache.get(id)?.tags ?? []]));
}

async function buildGenreData(
  artists: ArtistInfo[],
  token: string,
): Promise<GenreEntry[]> {
  if (!artists.length) return cache?.data.genreData ?? [];

  const ids = artists.map((a) => artistMbid(a.name) ?? "");
  const tagsById = await loadArtistTags(
    [...new Set(ids.filter(Boolean))],
    token,
  );
  const perArtist = ids.map((id) => (id ? (tagsById.get(id) ?? []) : []));

  const aggregated = new Map<string, number>();
  artists.forEach((artist, i) => {
    const tags = perArtist[i];
    const tagTotal = tags.reduce((sum, t) => sum + t.count, 0);
    if (tagTotal <= 0) return;
    const plays = parseInt(artist.count, 10) || 0;
    for (const t of tags) {
      if (!t.genre) continue;
      const weight = (t.count / tagTotal) * plays;
      aggregated.set(t.genre, (aggregated.get(t.genre) ?? 0) + weight);
    }
  });

  return [...aggregated.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([genre, count]) => ({ genre, count: Math.round(count * 100) / 100 }));
}

async function getSpotifyToken(
  clientId: string,
  clientSecret: string,
): Promise<string> {
  const now = Date.now();
  if (spotifyToken && now < spotifyToken.expiresAt) return spotifyToken.value;

  const creds = btoa(`${clientId}:${clientSecret}`);
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${creds}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  if (!res.ok) throw new Error("Failed to get Spotify token");

  const json = await res.json();
  spotifyToken = {
    value: json.access_token,
    expiresAt: now + (json.expires_in - 60) * 1000,
  };
  return spotifyToken.value;
}

async function fetchArtistImage(
  artistName: string,
  clientId: string,
  clientSecret: string,
): Promise<string> {
  if (!artistName || !clientId || !clientSecret) return "";

  const key = artistName.toLowerCase();
  const hit = imageCache.get(key);
  if (hit && Date.now() - hit.timestamp < LOOKUP_CACHE_MS) return hit.url;

  try {
    const token = await getSpotifyToken(clientId, clientSecret);
    const res = await fetch(
      `https://api.spotify.com/v1/search?q=${encodeURIComponent(artistName)}&type=artist&limit=1`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!res.ok) return hit?.url ?? "";
    const json = await res.json();
    const item = json?.artists?.items?.[0];
    const matches =
      typeof item?.name === "string" &&
      item.name.toLowerCase() === key;
    const url = matches ? (item?.images?.[0]?.url ?? "") : "";
    imageCache.set(key, { url, timestamp: Date.now() });
    return url;
  } catch (error) {
    logApiError("music-stats", "spotify", error);
    return hit?.url ?? cache?.data.topArtistImageUrl ?? "";
  }
}

async function buildStats(
  timeline: Timeline,
  token: string,
  spotifyClientId: string,
  spotifyClientSecret: string,
  userStatsPromise: Promise<number[]>,
): Promise<MusicStatsResult> {
  const nowMs = Date.now();
  const weekAgo = istDayStartSec(nowMs) - 6 * SECONDS_PER_DAY;

  const weeklyScrobbles = dailyBuckets(timeline, 7, nowMs);
  const streak = listeningStreak(timeline, nowMs);
  const artistsInfo: ArtistInfo[] = topArtists(
    timeline,
    weekAgo,
    TOP_ARTIST_COUNT,
  ).map((a) => ({ name: a.name, count: String(a.plays) }));
  const topArtistName = artistsInfo[0]?.name ?? "";

  const [upperStatsArray, genreData, topArtistImageUrl] = await Promise.all([
    userStatsPromise,
    buildGenreData(artistsInfo, token),
    fetchArtistImage(topArtistName, spotifyClientId, spotifyClientSecret),
  ]);

  return {
    weeklyScrobbles,
    upperStatsArray,
    artistsInfo,
    topArtistImageUrl: topArtistImageUrl || "",
    topArtistName,
    listeningStreak: streak,
    genreData,
  };
}

let pendingRequest: Promise<MusicStatsResult> | null = null;

export const GET: APIRoute = async () => {
  if (!LISTENBRAINZ_USERNAME) {
    return respond(
      { error: "ListenBrainz username not configured" },
      "ERROR",
      0,
      500,
    );
  }

  const token = LISTENBRAINZ_TOKEN ?? "";
  const now = Date.now();
  const anchorSec = Math.floor(now / 1000);
  const cacheAge = cache ? now - cache.timestamp : Number.POSITIVE_INFINITY;

  if (cache && cacheAge < SERVER_CACHE_MS) {
    return respond(cache.data, "HIT", cache.fetchedAt);
  }

  if (pendingRequest) {
    try {
      const data = await pendingRequest;
      return respond(data, "DEDUPED", cache?.fetchedAt ?? Date.now());
    } catch {}
  }

  const execute = async (): Promise<MusicStatsResult> => {
    const userStatsPromise = fetchUserStats(LISTENBRAINZ_USERNAME, token);
    const timeline = await getTimeline(
      LISTENBRAINZ_USERNAME,
      token,
      anchorSec,
    );
    const data = await buildStats(
      timeline,
      token,
      SPOTIFY_CLIENT_ID ?? "",
      SPOTIFY_CLIENT_SECRET ?? "",
      userStatsPromise,
    );
    cache = {
      data,
      timestamp: Date.now(),
      fetchedAt: effectiveFetchedAt(timeline),
    };
    return data;
  };

  const run = execute();
  pendingRequest = run;
  keepAlive(run);
  void run.catch(() => {}).finally(() => {
    if (pendingRequest === run) pendingRequest = null;
  });

  try {
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("Timeline fetch timeout")), 3500),
    );
    const data = await Promise.race([run, timeoutPromise]);
    return respond(data, "FRESH", cache?.fetchedAt ?? Date.now());
  } catch (error) {
    logApiError("music-stats", "timeline", error);
    if (cache && cache.timestamp > 0) {
      return respond(cache.data, "STALE", cache.fetchedAt);
    }

    const fallback = peekTimeline();
    if (fallback) {
      try {
        const userStatsPromise = fetchUserStats(
          LISTENBRAINZ_USERNAME,
          token,
        );
        const data = await buildStats(
          fallback,
          token,
          SPOTIFY_CLIENT_ID ?? "",
          SPOTIFY_CLIENT_SECRET ?? "",
          userStatsPromise,
        );
        const fetchedAt = effectiveFetchedAt(fallback);
        if (!cache || cache.timestamp === 0) {
          cache = { data, timestamp: 0, fetchedAt };
        }
        return respond(data, "STALE", fetchedAt);
      } catch (fallbackError) {
        logApiError("music-stats", "fallback", fallbackError);
      }
    }

    return respond(
      { error: "Failed to fetch music stats" },
      "ERROR",
      0,
      500,
    );
  }
};
