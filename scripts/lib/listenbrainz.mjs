import {
  LISTENBRAINZ_API,
  USER_AGENT,
  fromListenBrainz,
} from "../../src/lib/listenCore.mjs";

const PAGE_SIZE = 1000;
const MAX_PAGES = 120;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_RATE_LIMIT_RETRIES = 6;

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

async function listenBrainzFetch(url, token, maxRetries = 5) {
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

export async function fetchListensRange(username, token, fromSec, toSec) {
  const out = [];
  let maxTs = toSec + 1;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url =
      `${LISTENBRAINZ_API}/user/${encodeURIComponent(username)}/listens` +
      `?count=${PAGE_SIZE}&max_ts=${maxTs}`;
    const json = await (await listenBrainzFetch(url, token)).json();
    const raw = Array.isArray(json?.payload?.listens) ? json.payload.listens : [];
    let oldestTs = Number.POSITIVE_INFINITY;
    for (const item of raw) {
      const ts = Number(item?.listened_at);
      if (Number.isFinite(ts) && ts < oldestTs) oldestTs = ts;
      const listen = fromListenBrainz(item);
      if (listen && listen.ts >= fromSec && listen.ts <= toSec) out.push(listen);
    }
    if (
      raw.length < PAGE_SIZE ||
      !Number.isFinite(oldestTs) ||
      oldestTs < fromSec ||
      oldestTs >= maxTs
    ) {
      return out.sort((a, b) => a.ts - b.ts);
    }
    maxTs = oldestTs;
  }
  console.warn(
    `[listenbrainz] more than ${PAGE_SIZE * MAX_PAGES} listens in range; oldest are dropped`,
  );
  return out.sort((a, b) => a.ts - b.ts);
}
