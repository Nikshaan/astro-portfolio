import type { APIRoute } from "astro";
import {
  LISTENBRAINZ_TOKEN,
  LISTENBRAINZ_USERNAME,
  SPOTIFY_CLIENT_ID,
  SPOTIFY_CLIENT_SECRET,
  SPOTIFY_REFRESH_TOKEN,
} from "astro:env/server";
import { jsonResponse, keepAlive, logApiError } from "./apiResponse";
import {
  getTimeline,
  istDayStartSec,
  peekTimeline,
  type MusicHealth,
  type MusicSource,
  type Timeline,
} from "./musicTimeline";

const COLD_START_WAIT_MS = 9000;
const WARM_WAIT_MS = 3500;
const LOG_INTERVAL_MS = 60_000;

const lastLogged = new Map<string, number>();

function logThrottled(route: string, stage: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  const key = `${route}|${stage}|${message}`;
  const now = Date.now();
  if (now - (lastLogged.get(key) ?? 0) < LOG_INTERVAL_MS) return;
  lastLogged.set(key, now);
  if (lastLogged.size > 100) {
    const oldest = lastLogged.keys().next().value;
    if (oldest !== undefined) lastLogged.delete(oldest);
  }
  logApiError(route, stage, error);
}

function musicSource(): MusicSource | null {
  if (!LISTENBRAINZ_USERNAME) return null;
  const spotify =
    SPOTIFY_CLIENT_ID && SPOTIFY_CLIENT_SECRET && SPOTIFY_REFRESH_TOKEN
      ? {
          clientId: SPOTIFY_CLIENT_ID,
          clientSecret: SPOTIFY_CLIENT_SECRET,
          refreshToken: SPOTIFY_REFRESH_TOKEN,
        }
      : undefined;
  return {
    username: LISTENBRAINZ_USERNAME,
    token: LISTENBRAINZ_TOKEN ?? "",
    spotify,
  };
}

function respond(
  data: unknown,
  cacheStatus: "FRESH" | "STALE" | "ERROR",
  fetchedAt: number,
  health?: MusicHealth,
) {
  return jsonResponse(data, {
    status: cacheStatus === "ERROR" ? 503 : 200,
    cacheStatus,
    fetchedAt,
    cdn: cacheStatus === "FRESH" ? "music" : "stale",
    headers: health
      ? { "X-Music-Health": `spotify=${health.spotify}, history=${health.history}` }
      : undefined,
  });
}

function withTimeout<T>(task: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Timeline fetch timeout")), ms);
  });
  return Promise.race([task, timeout]).finally(() => clearTimeout(timer));
}

interface Built<T> {
  data: T;
  fetchedAt: number;
  health: MusicHealth;
}

export function createMusicRoute<T>(
  name: string,
  build: (timeline: Timeline, source: MusicSource) => Promise<T> | T,
): APIRoute {
  let memo: { key: string; result: Promise<Built<T>> } | null = null;
  let lastGood: Built<T> | null = null;

  function buildOnce(timeline: Timeline, source: MusicSource): Promise<Built<T>> {
    const key = `${timeline.version}:${istDayStartSec(Date.now())}`;
    if (memo?.key === key) {
      return memo.result.then((built) => ({
        ...built,
        fetchedAt: timeline.fetchedAt,
        health: timeline.health,
      }));
    }
    const result = Promise.resolve(build(timeline, source)).then((data) => ({
      data,
      fetchedAt: timeline.fetchedAt,
      health: timeline.health,
    }));
    memo = { key, result };
    result.catch(() => {
      if (memo?.key === key) memo = null;
    });
    return result;
  }

  return async () => {
    const source = musicSource();
    if (!source) {
      return respond({ error: "Music source is not configured" }, "ERROR", 0);
    }

    const run = getTimeline(source)
      .then((timeline) => buildOnce(timeline, source))
      .then((built) => {
        lastGood = built;
        return built;
      });
    keepAlive(run);

    try {
      const built = await withTimeout(run, lastGood ? WARM_WAIT_MS : COLD_START_WAIT_MS);
      return respond(built.data, "FRESH", built.fetchedAt, built.health);
    } catch (error) {
      logThrottled(name, "timeline", error);
      if (lastGood) {
        return respond(lastGood.data, "STALE", lastGood.fetchedAt, lastGood.health);
      }
      try {
        const fallback = peekTimeline(source);
        return respond(
          await build(fallback, source),
          "STALE",
          fallback.fetchedAt,
          fallback.health,
        );
      } catch (fallbackError) {
        logThrottled(name, "fallback", fallbackError);
        return respond({ error: `Failed to load ${name}` }, "ERROR", 0);
      }
    }
  };
}
