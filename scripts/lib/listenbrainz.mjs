export const API_BASE = "https://api.listenbrainz.org/1";
export const USER_AGENT = "nikshaan.dev-portfolio/1.0 ( https://nikshaan.dev )";

const PAGE_SIZE = 1000;
const MAX_PAGES = 25;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RATE_LIMIT_RETRIES = 3;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function rateLimitWaitMs(response) {
  const resetIn = parseInt(
    response.headers.get("X-RateLimit-Reset-In") ||
      response.headers.get("Retry-After") ||
      "3",
    10,
  );
  return Math.min(Math.max(resetIn, 1), 15) * 1000;
}

export async function listenBrainzFetch(url, token, maxRetries = 5) {
  const headers = { Accept: "application/json", "User-Agent": USER_AGENT };
  if (token) headers.Authorization = `Token ${token}`;

  let lastError = null;
  let rateLimitRetries = 0;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, { signal: controller.signal, headers });
      clearTimeout(timeoutId);
      if (response.status === 429 && rateLimitRetries < MAX_RATE_LIMIT_RETRIES) {
        rateLimitRetries++;
        await sleep(rateLimitWaitMs(response));
        attempt--;
        continue;
      }
      const contentType = response.headers.get("Content-Type") ?? "";
      if (response.ok && (response.status === 204 || contentType.includes("json"))) {
        return response;
      }
      if (response.ok) {
        lastError = new Error(`Non-JSON response (${contentType || "unknown"})`);
        await response.body?.cancel();
      } else {
        lastError = new Error(`HTTP ${response.status}`);
        if (response.status >= 400 && response.status < 500) break;
      }
    } catch (err) {
      clearTimeout(timeoutId);
      lastError = err;
    }
    if (attempt === maxRetries - 1) break;
    await sleep(Math.min(1000 * 2 ** attempt, 4000));
  }
  throw new Error(`Request failed for ${url}: ${String(lastError)}`);
}

function listenArtist(meta) {
  const names = meta?.additional_info?.artist_names;
  const first = Array.isArray(names) && typeof names[0] === "string" ? names[0].trim() : "";
  return first || String(meta?.artist_name ?? "").trim();
}

function listenArtistMbid(meta) {
  const mapping = meta?.mbid_mapping;
  const id =
    mapping?.artists?.[0]?.artist_mbid ??
    mapping?.artist_mbids?.[0] ??
    meta?.additional_info?.artist_mbids?.[0] ??
    "";
  return typeof id === "string" ? id : "";
}

function parsePage(json) {
  const raw = json?.payload?.listens;
  const list = Array.isArray(raw) ? raw : [];
  const listens = [];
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

export async function fetchListensRange(username, token, fromSec, toSec) {
  const out = [];
  let maxTs = toSec + 1;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url =
      `${API_BASE}/user/${encodeURIComponent(username)}/listens` +
      `?count=${PAGE_SIZE}&max_ts=${maxTs}`;
    const json = await (await listenBrainzFetch(url, token)).json();
    const { listens, rawCount, oldestTs } = parsePage(json);
    for (const l of listens) {
      if (l.ts >= fromSec && l.ts <= toSec) out.push(l);
    }
    if (rawCount < PAGE_SIZE || oldestTs < fromSec || !Number.isFinite(oldestTs)) {
      return out.sort((a, b) => a.ts - b.ts);
    }
    maxTs = oldestTs;
  }
  console.warn(
    `[listenbrainz] more than ${PAGE_SIZE * MAX_PAGES} listens in range; oldest are dropped`,
  );
  return out.sort((a, b) => a.ts - b.ts);
}
