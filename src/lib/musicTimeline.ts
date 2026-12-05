import snapshotData from "../generated/musicSnapshot.json";
import { TIMELINE_TTL_MS } from "./freshness";

export interface Scrobble {
  ts: number;
  artist: string;
}

export interface Timeline {
  scrobbles: Scrobble[];
  fromSec: number;
  toSec: number;
  fetchedAt: number;
}

interface SnapshotFile {
  artists: string[];
  artistMbids?: string[];
  scrobbles: [number, number][];
  fromSec: number;
  toSec: number;
  generatedAt: number;
}

interface Listen extends Scrobble {
  mbid: string;
}

const snapshot = snapshotData as SnapshotFile;

export const SNAPSHOT_GENERATED_AT = snapshot.generatedAt;

export function effectiveFetchedAt(timeline: Timeline): number {
  return timeline.fetchedAt > 0 ? timeline.fetchedAt : SNAPSHOT_GENERATED_AT;
}

export const LISTENBRAINZ_API = "https://api.listenbrainz.org/1";
const USER_AGENT = "nikshaan.dev-portfolio/1.0 ( https://nikshaan.dev )";

const PAGE_SIZE = 1000;
const MAX_PAGES = 25;
const REQUEST_TIMEOUT_MS = 8000;
const MAX_RATE_LIMIT_RETRIES = 3;
const MAX_RATE_LIMIT_WAIT_MS = 15_000;

export const SECONDS_PER_DAY = 86_400;
const SECONDS_PER_WEEK = 604_800;
export const ROLLING_DAYS = 365;
export const OVERLAP_SEC = 2 * SECONDS_PER_DAY;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class NonRetryableError extends Error {}

function rateLimitWaitSec(response: Response): number {
  const raw =
    response.headers.get("X-RateLimit-Reset-In") ||
    response.headers.get("Retry-After") ||
    "3";
  const sec = parseInt(raw, 10);
  return Number.isFinite(sec) && sec > 0 ? sec : 3;
}

function isJson(response: Response): boolean {
  return (response.headers.get("Content-Type") ?? "").includes("json");
}

export async function fetchWithRetry(
  url: string,
  token?: string,
  maxRetries = 3,
): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": USER_AGENT,
  };
  if (token) headers.Authorization = `Token ${token}`;

  let lastError: unknown = null;
  let rateLimitRetries = 0;
  let rateLimitWaitMs = 0;

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(
      () => controller.abort(),
      REQUEST_TIMEOUT_MS,
    );

    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers,
      });
      clearTimeout(timeoutId);

      if (response.status === 429) {
        if (
          rateLimitRetries >= MAX_RATE_LIMIT_RETRIES ||
          rateLimitWaitMs >= MAX_RATE_LIMIT_WAIT_MS
        ) {
          throw new NonRetryableError(
            "HTTP 429: rate limit retry budget exhausted",
          );
        }
        const waitMs = Math.min(
          rateLimitWaitSec(response) * 1000,
          MAX_RATE_LIMIT_WAIT_MS - rateLimitWaitMs,
        );
        rateLimitRetries++;
        rateLimitWaitMs += waitMs;
        await sleep(waitMs);
        attempt--;
        continue;
      }
      if (response.ok) {
        if (response.status === 204 || isJson(response)) return response;
        lastError = new Error(
          `Non-JSON response (${response.headers.get("Content-Type") ?? "unknown"})`,
        );
        await response.body?.cancel();
      } else if (response.status >= 400 && response.status < 500) {
        throw new NonRetryableError(`HTTP ${response.status}`);
      } else {
        lastError = new Error(`Unexpected HTTP status ${response.status}`);
      }
    } catch (err) {
      clearTimeout(timeoutId);
      if (err instanceof NonRetryableError) {
        throw new Error(`Request failed for ${url}: ${err.message}`);
      }
      lastError = err;
      if (attempt === maxRetries - 1) break;
    }

    await sleep(Math.min(1000 * Math.pow(2, attempt), 4000));
  }

  throw new Error(`Max retries exceeded for ${url}: ${String(lastError)}`);
}

function listensUrl(username: string, maxTs: number): string {
  return (
    `${LISTENBRAINZ_API}/user/${encodeURIComponent(username)}/listens` +
    `?count=${PAGE_SIZE}&max_ts=${maxTs}`
  );
}

interface ListenMeta {
  artist_name?: string;
  additional_info?: { artist_names?: unknown; artist_mbids?: unknown };
  mbid_mapping?: {
    artists?: { artist_mbid?: string }[];
    artist_mbids?: string[];
  };
}

function listenArtist(meta: ListenMeta | undefined): string {
  const names = meta?.additional_info?.artist_names;
  const first =
    Array.isArray(names) && typeof names[0] === "string" ? names[0].trim() : "";
  return first || String(meta?.artist_name ?? "").trim();
}

function listenArtistMbid(meta: ListenMeta | undefined): string {
  const mapping = meta?.mbid_mapping;
  const extra = meta?.additional_info?.artist_mbids;
  const id =
    mapping?.artists?.[0]?.artist_mbid ??
    mapping?.artist_mbids?.[0] ??
    (Array.isArray(extra) ? extra[0] : undefined) ??
    "";
  return typeof id === "string" ? id : "";
}

function parsePage(raw: unknown): {
  listens: Listen[];
  rawCount: number;
  oldestTs: number;
} {
  const root = raw as { payload?: { listens?: unknown } } | null;
  const list = Array.isArray(root?.payload?.listens)
    ? (root.payload.listens as {
        listened_at?: unknown;
        track_metadata?: ListenMeta;
      }[])
    : [];

  const listens: Listen[] = [];
  let oldestTs = Number.POSITIVE_INFINITY;
  for (const l of list) {
    const ts = Number(l?.listened_at);
    if (!Number.isFinite(ts)) continue;
    if (ts < oldestTs) oldestTs = ts;
    const artist = listenArtist(l?.track_metadata);
    if (!artist) continue;
    listens.push({ ts, artist, mbid: listenArtistMbid(l?.track_metadata) });
  }
  return { listens, rawCount: list.length, oldestTs };
}

const artistMbids = new Map<string, string>();

function rememberMbid(artist: string, mbid: string): void {
  if (mbid) artistMbids.set(artist.toLowerCase(), mbid);
}

export function artistMbid(name: string): string | undefined {
  return artistMbids.get(name.toLowerCase());
}

async function fetchRangeOrThrow(
  username: string,
  token: string,
  fromSec: number,
  toSec: number,
): Promise<Scrobble[]> {
  const scrobbles: Scrobble[] = [];
  let maxTs = toSec + 1;

  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetchWithRetry(listensUrl(username, maxTs), token);
    const { listens, rawCount, oldestTs } = parsePage(await res.json());

    for (const l of listens) {
      if (l.ts < fromSec || l.ts > toSec) continue;
      rememberMbid(l.artist, l.mbid);
      scrobbles.push({ ts: l.ts, artist: l.artist });
    }

    if (
      rawCount < PAGE_SIZE ||
      !Number.isFinite(oldestTs) ||
      oldestTs < fromSec
    ) {
      return scrobbles.sort((a, b) => a.ts - b.ts);
    }
    maxTs = oldestTs;
  }

  console.warn(
    JSON.stringify({
      scope: "music-timeline",
      msg: "listen count exceeds fetch cap; oldest listens in range are dropped",
      cap: PAGE_SIZE * MAX_PAGES,
    }),
  );
  return scrobbles.sort((a, b) => a.ts - b.ts);
}

interface TimelineState {
  scrobbles: Scrobble[];
  coveredToSec: number;
  fetchedAt: number;
}

function decodeSnapshot(): TimelineState {
  snapshot.artists.forEach((name, i) =>
    rememberMbid(name, snapshot.artistMbids?.[i] ?? ""),
  );
  const scrobbles: Scrobble[] = snapshot.scrobbles.map(([ts, idx]) => ({
    ts,
    artist: snapshot.artists[idx] ?? "",
  }));
  return { scrobbles, coveredToSec: snapshot.toSec, fetchedAt: 0 };
}

function pruneOld(scrobbles: Scrobble[], cutoffSec: number): Scrobble[] {
  let start = 0;
  while (start < scrobbles.length && scrobbles[start].ts < cutoffSec) start++;
  return start === 0 ? scrobbles : scrobbles.slice(start);
}

function toTimeline(s: TimelineState, anchorSec: number): Timeline {
  return {
    scrobbles: s.scrobbles,
    fromSec: anchorSec - ROLLING_DAYS * SECONDS_PER_DAY,
    toSec: s.coveredToSec,
    fetchedAt: s.fetchedAt,
  };
}

async function refresh(
  username: string,
  token: string,
  anchorSec: number,
  base: TimelineState,
): Promise<TimelineState> {
  const nowSec = Math.floor(Date.now() / 1000);
  const upToSec = Math.min(anchorSec, nowSec);
  const cutoffSec = upToSec - ROLLING_DAYS * SECONDS_PER_DAY;
  const needsFullFetch =
    base.coveredToSec <= 0 || base.coveredToSec < cutoffSec;
  const fromSec = needsFullFetch
    ? cutoffSec
    : Math.max(cutoffSec, base.coveredToSec - OVERLAP_SEC);

  if (fromSec > upToSec) {
    return {
      scrobbles: pruneOld(base.scrobbles, cutoffSec),
      coveredToSec: base.coveredToSec,
      fetchedAt: base.fetchedAt,
    };
  }

  const delta = await fetchRangeOrThrow(username, token, fromSec, upToSec);
  const keptBase = needsFullFetch
    ? []
    : base.scrobbles.filter((s) => s.ts >= cutoffSec && s.ts < fromSec);
  const merged = keptBase.concat(delta);

  return { scrobbles: merged, coveredToSec: upToSec, fetchedAt: Date.now() };
}

let state: TimelineState | null = null;
let pending: Promise<TimelineState> | null = null;

export function peekTimeline(): Timeline | null {
  if (!state) return null;
  return toTimeline(state, state.coveredToSec);
}

export async function getTimeline(
  username: string,
  token: string,
  anchorSec: number,
  options?: { force?: boolean },
): Promise<Timeline> {
  const force = options?.force === true;
  if (!state) state = decodeSnapshot();

  const now = Date.now();
  if (!force && now - state.fetchedAt < TIMELINE_TTL_MS) {
    return toTimeline(state, anchorSec);
  }

  if (pending) {
    try {
      return toTimeline(await pending, anchorSec);
    } catch (err) {
      if (state.fetchedAt > 0) return toTimeline(state, anchorSec);
      throw err;
    }
  }

  const base = state;
  const run = refresh(username, token, anchorSec, base).then((s) => {
    state = s;
    return s;
  });
  pending = run;
  void run.catch(() => {}).finally(() => {
    if (pending === run) pending = null;
  });

  try {
    return toTimeline(await run, anchorSec);
  } catch (err) {
    if (state.fetchedAt > 0) return toTimeline(state, anchorSec);
    throw err;
  }
}

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

function istParts(ms: number) {
  const ist = new Date(ms + IST_OFFSET_MS);
  return {
    year: ist.getUTCFullYear(),
    month: ist.getUTCMonth(),
    date: ist.getUTCDate(),
  };
}

function istMidnightUtcMs(p: { year: number; month: number; date: number }) {
  return Date.UTC(p.year, p.month, p.date) - IST_OFFSET_MS;
}

function toIstDateString(ms: number): string {
  const { year, month, date } = istParts(ms);
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(date).padStart(2, "0")}`;
}

export function istDayStartSec(nowMs: number): number {
  return Math.floor(istMidnightUtcMs(istParts(nowMs)) / 1000);
}

export interface DailyScrobble {
  name: string;
  scrobbles: number;
}

export function dailyBuckets(
  timeline: Timeline,
  days: number,
  nowMs: number,
): DailyScrobble[] {
  const todayStart = istMidnightUtcMs(istParts(nowMs));
  const counts = new Map<string, number>();
  for (const s of timeline.scrobbles) {
    const key = toIstDateString(s.ts * 1000);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const out: DailyScrobble[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const dayStart = todayStart - i * DAY_MS;
    const d = new Date(dayStart + IST_OFFSET_MS);
    const label = `${DAY_LABELS[d.getUTCDay()]} ${d.getUTCDate()}`;
    out.push({
      name: label,
      scrobbles: counts.get(toIstDateString(dayStart)) ?? 0,
    });
  }
  return out;
}

export function listeningStreak(timeline: Timeline, nowMs: number): number {
  const days = new Set<string>();
  for (const s of timeline.scrobbles) days.add(toIstDateString(s.ts * 1000));

  const todayStart = istMidnightUtcMs(istParts(nowMs));
  let streak = days.has(toIstDateString(todayStart)) ? 1 : 0;

  for (let i = 1; ; i++) {
    const dayStart = todayStart - i * DAY_MS;
    if (dayStart < timeline.fromSec * 1000) break;
    if (!days.has(toIstDateString(dayStart))) break;
    streak++;
  }
  return streak;
}

export interface ArtistCount {
  name: string;
  plays: number;
}

export function topArtists(
  timeline: Timeline,
  sinceSec: number,
  limit: number,
): ArtistCount[] {
  const counts = new Map<string, number>();
  const labels = new Map<string, string>();

  for (const s of timeline.scrobbles) {
    if (s.ts < sinceSec) continue;
    const key = s.artist.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (!labels.has(key)) labels.set(key, s.artist);
  }

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([key, plays]) => ({ name: labels.get(key) ?? key, plays }));
}

export interface HeatmapWeek {
  from: number;
  to: number;
}

export function calendarWeeks(nowMs: number, count: number): HeatmapWeek[] {
  const istDate = new Date(nowMs + IST_OFFSET_MS);
  const day = istDate.getUTCDay();
  const daysSinceMonday = (day + 6) % 7;
  const currentMonStartSec =
    istDayStartSec(nowMs) - daysSinceMonday * SECONDS_PER_DAY;

  const weeks: HeatmapWeek[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const from = currentMonStartSec - i * SECONDS_PER_WEEK;
    const to = from + SECONDS_PER_WEEK - 1;
    weeks.push({ from, to });
  }
  return weeks;
}

export function weeklyPlayMatrix(
  timeline: Timeline,
  weeks: HeatmapWeek[],
  artists: ArtistCount[],
): number[][] {
  const rowByKey = new Map<string, number[]>();
  const keys = artists.map((a) => a.name.toLowerCase());
  keys.forEach((k) => rowByKey.set(k, new Array(weeks.length).fill(0)));

  if (!weeks.length) return keys.map((k) => rowByKey.get(k)!);

  const first = weeks[0].from;
  for (const s of timeline.scrobbles) {
    const row = rowByKey.get(s.artist.toLowerCase());
    if (!row) continue;
    if (s.ts < first) continue;
    const ix = Math.floor((s.ts - first) / SECONDS_PER_WEEK);
    if (ix >= 0 && ix < weeks.length) row[ix] += 1;
  }

  return keys.map((k) => rowByKey.get(k)!);
}
