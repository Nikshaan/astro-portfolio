import snapshotData from "../generated/musicSnapshot.json";
import { keepAlive } from "./apiResponse";
import {
  HISTORY_FALLBACK_REFRESH_MS,
  HISTORY_REFRESH_MS,
  SPOTIFY_REFRESH_MS,
} from "./freshness";
import {
  LISTENBRAINZ_API,
  USER_AGENT,
  fromListenBrainz,
  fromSpotify,
  mergeRecent,
  qualifyingListens,
  totalsKeys,
} from "./listenCore.mjs";

export { LISTENBRAINZ_API };

export interface Scrobble {
  ts: number;
  artist: string;
  trackKey?: number;
  albumKey?: number;
}

export interface MusicHealth {
  spotify: "ok" | "error" | "off";
  history: "ok" | "error" | "lagging";
}

export interface Timeline {
  scrobbles: Scrobble[];
  fromSec: number;
  fetchedAt: number;
  totals: number[];
  version: number;
  health: MusicHealth;
}

export interface SpotifyUserAuth {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export interface MusicSource {
  username: string;
  token: string;
  spotify?: SpotifyUserAuth;
}

interface Listen {
  ts: number;
  artist: string;
  track: string;
  album: string;
  durationSec: number;
  playedSec: number | null;
  mbid: string;
}

interface SnapshotFile {
  artists: string[];
  artistMbids?: string[];
  scrobbles: [number, number][];
  toSec: number;
  generatedAt: number;
  totals?: {
    plays: number;
    tracks: number[];
    artists: number[];
    albums: number[];
  };
}

const snapshot = snapshotData as unknown as SnapshotFile;

const baseTotals = {
  toSec: snapshot.toSec,
  plays: snapshot.totals?.plays ?? 0,
  tracks: new Set(snapshot.totals?.tracks ?? []),
  artists: new Set(snapshot.totals?.artists ?? []),
  albums: new Set(snapshot.totals?.albums ?? []),
};

export const SECONDS_PER_DAY = 86_400;
const SECONDS_PER_WEEK = 604_800;
const ROLLING_DAYS = 365;
const OVERLAP_SEC = 2 * SECONDS_PER_DAY;
const CONTEXT_SEC = 6 * 60 * 60;
const CLOCK_SKEW_SEC = 120;

const PAGE_SIZE = 1000;
const MAX_PAGES = 25;
const REQUEST_TIMEOUT_MS = 8000;
const MAX_RETRIES = 3;
const MAX_RATE_LIMIT_RETRIES = 3;
const MAX_RATE_LIMIT_WAIT_MS = 15_000;
const HISTORY_RETRY_MS = 30_000;
const HISTORY_LAG_WARN_SEC = 3 * 60 * 60;

const SPOTIFY_API = "https://api.spotify.com/v1";
const SPOTIFY_PAGE_LIMIT = 50;
const SPOTIFY_FULL_RESYNC_MS = 30 * 60 * 1000;
const SPOTIFY_TIMEOUT_MS = 4000;
const SPOTIFY_ERROR_BACKOFF_MS = 60_000;
const SPOTIFY_AUTH_BACKOFF_MS = 5 * 60_000;
const RECENT_RETENTION_SEC = 2 * SECONDS_PER_DAY;
const RECENT_MAX_ITEMS = 500;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function logTimeline(level: "error" | "warn", stage: string, message: string): void {
  const line = JSON.stringify({ level, scope: "music-timeline", stage, message });
  if (level === "error") console.error(line);
  else console.warn(line);
}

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
  { timeoutMs = REQUEST_TIMEOUT_MS, retries = MAX_RETRIES } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": USER_AGENT,
  };
  if (token) headers.Authorization = `Token ${token}`;

  let lastError: unknown = null;
  let rateLimitRetries = 0;
  let rateLimitWaitMs = 0;

  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(timeoutMs),
        headers,
      });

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
      if (err instanceof NonRetryableError) {
        throw new Error(`Request failed for ${url}: ${err.message}`);
      }
      lastError = err;
      if (attempt === retries - 1) break;
    }

    await sleep(Math.min(1000 * Math.pow(2, attempt), 4000));
  }

  throw new Error(`Max retries exceeded for ${url}: ${String(lastError)}`);
}

const artistMbids = new Map<string, string>();

function rememberMbid(artist: string, mbid: string): void {
  if (mbid) artistMbids.set(artist.toLowerCase(), mbid);
}

export function artistMbid(name: string): string | undefined {
  return artistMbids.get(name.toLowerCase());
}

async function fetchListenBrainzRange(
  username: string,
  token: string,
  fromSec: number,
  toSec: number,
): Promise<Listen[]> {
  const listens: Listen[] = [];
  let maxTs = toSec + 1;

  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await fetchWithRetry(
      `${LISTENBRAINZ_API}/user/${encodeURIComponent(username)}/listens?count=${PAGE_SIZE}&max_ts=${maxTs}`,
      token,
    );
    const json = (await res.json()) as { payload?: { listens?: unknown } };
    const raw = Array.isArray(json?.payload?.listens)
      ? (json.payload.listens as { listened_at?: unknown }[])
      : [];

    let oldestTs = Number.POSITIVE_INFINITY;
    for (const item of raw) {
      const ts = Number(item?.listened_at);
      if (Number.isFinite(ts) && ts < oldestTs) oldestTs = ts;
      const listen = fromListenBrainz(item) as Listen | null;
      if (!listen || listen.ts < fromSec || listen.ts > toSec) continue;
      rememberMbid(listen.artist, listen.mbid);
      listens.push(listen);
    }

    if (
      raw.length < PAGE_SIZE ||
      !Number.isFinite(oldestTs) ||
      oldestTs < fromSec ||
      oldestTs >= maxTs
    ) {
      return listens;
    }
    maxTs = oldestTs;
  }

  logTimeline(
    "warn",
    "listenbrainz",
    `listen count exceeds fetch cap of ${PAGE_SIZE * MAX_PAGES}; oldest listens in range are dropped`,
  );
  return listens;
}

class SpotifyError extends Error {
  constructor(
    message: string,
    readonly backoffMs: number,
  ) {
    super(message);
  }
}

let spotifyAccess: { value: string; expiresAt: number } | null = null;
let spotifyBlockedUntil = 0;

function retryAfterMs(response: Response, fallbackMs: number): number {
  const sec = Number(response.headers.get("Retry-After"));
  return Number.isFinite(sec) && sec > 0 ? sec * 1000 : fallbackMs;
}

async function spotifyAccessToken(auth: SpotifyUserAuth): Promise<string> {
  if (spotifyAccess && Date.now() < spotifyAccess.expiresAt) {
    return spotifyAccess.value;
  }
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    signal: AbortSignal.timeout(SPOTIFY_TIMEOUT_MS),
    headers: {
      Authorization: `Basic ${btoa(`${auth.clientId}:${auth.clientSecret}`)}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: auth.refreshToken,
    }),
  });
  if (res.status === 400 || res.status === 401) {
    await res.body?.cancel();
    throw new SpotifyError(
      `Spotify rejected the refresh token (HTTP ${res.status}); re-run scripts/spotify-auth.mjs`,
      SPOTIFY_AUTH_BACKOFF_MS,
    );
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new SpotifyError(
      `Spotify token refresh failed: HTTP ${res.status}`,
      retryAfterMs(res, SPOTIFY_ERROR_BACKOFF_MS),
    );
  }
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) {
    throw new SpotifyError("Spotify token refresh returned no token", SPOTIFY_ERROR_BACKOFF_MS);
  }
  spotifyAccess = {
    value: json.access_token,
    expiresAt: Date.now() + Math.max(60, (json.expires_in ?? 3600) - 60) * 1000,
  };
  return spotifyAccess.value;
}

export function spotifyAvailable(): boolean {
  return Date.now() >= spotifyBlockedUntil;
}

export async function spotifyGet(
  auth: SpotifyUserAuth,
  path: string,
): Promise<unknown> {
  if (Date.now() < spotifyBlockedUntil) {
    throw new SpotifyError("Spotify calls paused after an earlier failure", 0);
  }
  try {
    const access = await spotifyAccessToken(auth);
    const res = await fetch(`${SPOTIFY_API}${path}`, {
      signal: AbortSignal.timeout(SPOTIFY_TIMEOUT_MS),
      headers: { Authorization: `Bearer ${access}` },
    });
    if (res.ok) return await res.json();
    await res.body?.cancel();
    if (res.status === 401) {
      spotifyAccess = null;
      throw new SpotifyError("Spotify access token expired", 0);
    }
    throw new SpotifyError(
      `Spotify ${path.split("?")[0]} failed: HTTP ${res.status}`,
      res.status === 429
        ? retryAfterMs(res, SPOTIFY_ERROR_BACKOFF_MS)
        : SPOTIFY_ERROR_BACKOFF_MS,
    );
  } catch (error) {
    const backoff =
      error instanceof SpotifyError ? error.backoffMs : SPOTIFY_ERROR_BACKOFF_MS / 4;
    if (backoff > 0) {
      spotifyBlockedUntil = Math.max(spotifyBlockedUntil, Date.now() + backoff);
    }
    throw error;
  }
}

async function fetchSpotifyPlays(
  auth: SpotifyUserAuth,
  afterMs: number | null,
): Promise<{ listens: Listen[]; newestMs: number }> {
  const query = afterMs ? `&after=${afterMs}` : "";
  const json = (await spotifyGet(
    auth,
    `/me/player/recently-played?limit=${SPOTIFY_PAGE_LIMIT}${query}`,
  )) as { items?: { played_at?: string }[] };
  const items = Array.isArray(json.items) ? json.items : [];

  if (afterMs && items.length >= SPOTIFY_PAGE_LIMIT) {
    return fetchSpotifyPlays(auth, null);
  }

  let newestMs = afterMs ?? 0;
  const listens: Listen[] = [];
  for (const item of items) {
    const playedMs = Date.parse(item?.played_at ?? "");
    if (Number.isFinite(playedMs) && playedMs > newestMs) newestMs = playedMs;
    const listen = fromSpotify(item) as Listen | null;
    if (listen) listens.push(listen);
  }
  return { listens, newestMs };
}

interface HistoryWindow {
  older: Scrobble[];
  windowFromSec: number;
  history: Listen[];
  historyToSec: number;
  newestHistorySec: number;
}

interface TimelineState {
  window: HistoryWindow;
  recent: Listen[];
  recentCursorMs: number;
  spotifyOkAt: number;
  spotifyNextAt: number;
  spotifyFailing: boolean;
  historyOkAt: number;
  historyNextAt: number;
  historyFailing: boolean;
  scrobbles: Scrobble[];
  totals: number[];
  version: number;
}

function computeTotals(scrobbles: Scrobble[]): number[] {
  let plays = baseTotals.plays;
  const tracks = new Set<number>();
  const artists = new Set<number>();
  const albums = new Set<number>();
  for (let i = lowerBound(scrobbles, baseTotals.toSec + 1); i < scrobbles.length; i++) {
    const s = scrobbles[i];
    plays++;
    if (s.trackKey !== undefined && !baseTotals.tracks.has(s.trackKey)) {
      tracks.add(s.trackKey);
    }
    const artistKey = totalsKeys({ artist: s.artist, track: "", album: "" }).artist;
    if (!baseTotals.artists.has(artistKey)) artists.add(artistKey);
    if (s.albumKey && !baseTotals.albums.has(s.albumKey)) albums.add(s.albumKey);
  }
  return [
    plays,
    baseTotals.tracks.size + tracks.size,
    baseTotals.artists.size + artists.size,
    baseTotals.albums.size + albums.size,
  ];
}

function toScrobble(listen: Listen): Scrobble {
  const keys = totalsKeys(listen);
  return {
    ts: listen.ts,
    artist: listen.artist,
    trackKey: keys.track,
    albumKey: keys.album || undefined,
  };
}

function lowerBound(scrobbles: Scrobble[], ts: number): number {
  let lo = 0;
  let hi = scrobbles.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (scrobbles[mid].ts < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function rollingStartSec(nowSec: number): number {
  return nowSec - ROLLING_DAYS * SECONDS_PER_DAY;
}

let state: TimelineState | null = null;
let historyInflight: Promise<void> | null = null;
let spotifyInflight: Promise<void> | null = null;

function ensureState(): TimelineState {
  if (state) return state;
  snapshot.artists.forEach((name, i) =>
    rememberMbid(name, snapshot.artistMbids?.[i] ?? ""),
  );
  const scrobbles: Scrobble[] = snapshot.scrobbles.map(([ts, idx]) => ({
    ts,
    artist: snapshot.artists[idx] ?? "",
  }));
  state = {
    window: {
      older: scrobbles,
      windowFromSec: snapshot.toSec,
      history: [],
      historyToSec: snapshot.toSec,
      newestHistorySec: snapshot.toSec,
    },
    recent: [],
    recentCursorMs: 0,
    spotifyOkAt: 0,
    spotifyNextAt: 0,
    spotifyFailing: false,
    historyOkAt: 0,
    historyNextAt: 0,
    historyFailing: false,
    scrobbles,
    totals: computeTotals(scrobbles),
    version: 0,
  };
  return state;
}

function rebuild(s: TimelineState): void {
  const nowSec = nowSeconds();
  const { older, windowFromSec, history } = s.window;
  const contextFromSec = windowFromSec - CONTEXT_SEC;
  const recent = s.recent.filter(
    (l) => l.ts >= contextFromSec && l.ts <= nowSec + CLOCK_SKEW_SEC,
  );
  const delta = (qualifyingListens(mergeRecent(history, recent)) as Listen[])
    .filter((l) => l.ts >= windowFromSec)
    .map(toScrobble);
  const keepFrom = lowerBound(older, rollingStartSec(nowSec));
  s.scrobbles = (keepFrom === 0 ? older : older.slice(keepFrom)).concat(delta);
  s.totals = computeTotals(s.scrobbles);
  s.version++;
}

async function loadHistory(
  source: MusicSource,
  s: TimelineState,
): Promise<HistoryWindow> {
  const nowSec = nowSeconds();
  const cutoffSec = rollingStartSec(nowSec);
  const base = s.window;
  const needsFullFetch = base.historyToSec <= 0 || base.historyToSec < cutoffSec;
  const windowFromSec = needsFullFetch
    ? cutoffSec
    : Math.max(cutoffSec, base.historyToSec - OVERLAP_SEC);
  const older = needsFullFetch
    ? []
    : s.scrobbles.slice(lowerBound(s.scrobbles, cutoffSec), lowerBound(s.scrobbles, windowFromSec));
  const history = await fetchListenBrainzRange(
    source.username,
    source.token,
    windowFromSec - CONTEXT_SEC,
    nowSec,
  );
  let newestHistorySec = base.newestHistorySec;
  for (const l of history) if (l.ts > newestHistorySec) newestHistorySec = l.ts;
  return { older, windowFromSec, history, historyToSec: nowSec, newestHistorySec };
}

async function runHistory(source: MusicSource): Promise<void> {
  const s = ensureState();
  try {
    s.window = await loadHistory(source, s);
    s.historyOkAt = Date.now();
    s.historyFailing = false;
    const healthySpotify = Boolean(source.spotify) && !s.spotifyFailing;
    s.historyNextAt =
      Date.now() + (healthySpotify ? HISTORY_REFRESH_MS : HISTORY_FALLBACK_REFRESH_MS);
    rebuild(s);
  } catch (error) {
    s.historyFailing = true;
    s.historyNextAt = Date.now() + HISTORY_RETRY_MS;
    logTimeline("error", "listenbrainz", errorMessage(error));
  }
}

function mergeIntoRecent(existing: Listen[], incoming: Listen[]): Listen[] {
  const minTs = nowSeconds() - RECENT_RETENTION_SEC;
  const byKey = new Map<string, Listen>();
  for (const l of existing.concat(incoming)) {
    if (l.ts >= minTs) byKey.set(`${l.ts}|${l.track.toLowerCase()}`, l);
  }
  return [...byKey.values()]
    .sort((a, b) => b.ts - a.ts)
    .slice(0, RECENT_MAX_ITEMS);
}

async function runSpotify(auth: SpotifyUserAuth): Promise<void> {
  const s = ensureState();
  try {
    const fullResync =
      s.recentCursorMs === 0 || Date.now() - s.spotifyOkAt > SPOTIFY_FULL_RESYNC_MS;
    const { listens, newestMs } = await fetchSpotifyPlays(
      auth,
      fullResync ? null : s.recentCursorMs,
    );
    s.spotifyOkAt = Date.now();
    s.spotifyFailing = false;
    s.spotifyNextAt = Date.now() + SPOTIFY_REFRESH_MS;
    if (newestMs > s.recentCursorMs) s.recentCursorMs = newestMs;
    if (listens.length > 0) {
      s.recent = mergeIntoRecent(s.recent, listens);
      rebuild(s);
    }
  } catch (error) {
    if (!s.spotifyFailing) logTimeline("error", "spotify", errorMessage(error));
    s.spotifyFailing = true;
    s.spotifyNextAt = Math.max(Date.now() + SPOTIFY_REFRESH_MS, spotifyBlockedUntil);
  }
}

function health(s: TimelineState, source: MusicSource): MusicHealth {
  const nowSec = nowSeconds();
  const lagging = s.recent.some(
    (l) =>
      l.ts < nowSec - HISTORY_LAG_WARN_SEC && l.ts > s.window.newestHistorySec + 5,
  );
  return {
    spotify: !source.spotify ? "off" : s.spotifyFailing ? "error" : "ok",
    history:
      s.historyFailing || s.historyOkAt === 0 ? "error" : lagging ? "lagging" : "ok",
  };
}

function toTimeline(s: TimelineState, source: MusicSource): Timeline {
  const syncedAt = Math.max(s.spotifyOkAt, s.historyOkAt);
  return {
    scrobbles: s.scrobbles,
    fromSec: rollingStartSec(nowSeconds()),
    fetchedAt: syncedAt > 0 ? syncedAt : snapshot.generatedAt,
    totals: s.totals,
    version: s.version,
    health: health(s, source),
  };
}

export function peekTimeline(source: MusicSource): Timeline {
  return toTimeline(ensureState(), source);
}

export async function getTimeline(source: MusicSource): Promise<Timeline> {
  const s = ensureState();
  const now = Date.now();

  if (now >= s.historyNextAt && !historyInflight) {
    historyInflight = runHistory(source).finally(() => {
      historyInflight = null;
    });
  }
  if (source.spotify && now >= s.spotifyNextAt && !spotifyInflight) {
    spotifyInflight = runSpotify(source.spotify).finally(() => {
      spotifyInflight = null;
    });
  }

  if (historyInflight) {
    keepAlive(historyInflight);
    if (s.historyOkAt === 0 && !s.historyFailing) await historyInflight;
  }
  if (spotifyInflight) await spotifyInflight;

  if (s.historyOkAt === 0) {
    throw new Error("ListenBrainz history is not available yet");
  }
  return toTimeline(s, source);
}

const IST_OFFSET_SEC = 19_800;
const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

function istDay(sec: number): number {
  return Math.floor((sec + IST_OFFSET_SEC) / SECONDS_PER_DAY);
}

export function istDayStartSec(nowMs: number): number {
  return istDay(Math.floor(nowMs / 1000)) * SECONDS_PER_DAY - IST_OFFSET_SEC;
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
  const today = istDay(Math.floor(nowMs / 1000));
  const firstDay = today - days + 1;
  const counts = new Array<number>(days).fill(0);
  const { scrobbles } = timeline;
  const start = lowerBound(scrobbles, firstDay * SECONDS_PER_DAY - IST_OFFSET_SEC);
  for (let i = start; i < scrobbles.length; i++) {
    const idx = istDay(scrobbles[i].ts) - firstDay;
    if (idx >= 0 && idx < days) counts[idx]++;
  }
  return counts.map((scrobbles, i) => {
    const d = new Date((firstDay + i) * SECONDS_PER_DAY * 1000);
    return { name: `${DAY_LABELS[d.getUTCDay()]} ${d.getUTCDate()}`, scrobbles };
  });
}

export function listeningStreak(timeline: Timeline, nowMs: number): number {
  const { scrobbles } = timeline;
  let cursor = scrobbles.length - 1;
  const playedOn = (day: number): boolean => {
    while (cursor >= 0 && istDay(scrobbles[cursor].ts) > day) cursor--;
    return cursor >= 0 && istDay(scrobbles[cursor].ts) === day;
  };

  const today = istDay(Math.floor(nowMs / 1000));
  let streak = playedOn(today) ? 1 : 0;
  for (let day = today - 1; day * SECONDS_PER_DAY - IST_OFFSET_SEC >= timeline.fromSec; day--) {
    if (!playedOn(day)) break;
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
  const { scrobbles } = timeline;

  for (let i = lowerBound(scrobbles, sinceSec); i < scrobbles.length; i++) {
    const s = scrobbles[i];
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
  const today = istDay(Math.floor(nowMs / 1000));
  const daysSinceMonday = (new Date(today * SECONDS_PER_DAY * 1000).getUTCDay() + 6) % 7;
  const currentMonStartSec =
    (today - daysSinceMonday) * SECONDS_PER_DAY - IST_OFFSET_SEC;

  const weeks: HeatmapWeek[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const from = currentMonStartSec - i * SECONDS_PER_WEEK;
    weeks.push({ from, to: from + SECONDS_PER_WEEK - 1 });
  }
  return weeks;
}

export function weeklyPlayMatrix(
  timeline: Timeline,
  weeks: HeatmapWeek[],
  artists: ArtistCount[],
): number[][] {
  const rows = artists.map(() => new Array<number>(weeks.length).fill(0));
  if (!weeks.length) return rows;

  const rowByKey = new Map<string, number[]>();
  artists.forEach((a, i) => rowByKey.set(a.name.toLowerCase(), rows[i]));

  const first = weeks[0].from;
  const { scrobbles } = timeline;
  for (let i = lowerBound(scrobbles, first); i < scrobbles.length; i++) {
    const s = scrobbles[i];
    const row = rowByKey.get(s.artist.toLowerCase());
    if (!row) continue;
    const ix = Math.floor((s.ts - first) / SECONDS_PER_WEEK);
    if (ix >= 0 && ix < weeks.length) row[ix] += 1;
  }
  return rows;
}
