import { getPersistentEntry, setPersistentCache } from "./persistentCache";

export interface LiveSnapshot<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  fetchedAt: number | null;
}

export interface LiveResourceOptions<T> {
  key: string;
  url: string;
  validate: (data: unknown) => T;
  freshMs: number;
  pollMs: number;
  staleAfterMs?: number;
  maxAgeMs?: number;
  onFetch?: () => void;
  onChange?: (data: T) => void;
  isUsable?: (data: T) => boolean;
  snapshotUrl?: string;
}

const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const VISIBILITY_MIN_GAP_MS = 30_000;
const STALE_RETRY_MS = [2500, 8000] as const;
const OLDER_TOLERANCE_MS = 5_000;
const PERSIST_MIN_GAP_MS = 60_000;
const DEGRADED_CACHE_STATUSES = new Set(["FALLBACK", "UPSTREAM_ERROR", "ERROR"]);

type Listener<T> = (snapshot: LiveSnapshot<T>) => void;

function buildApiUrl(path: string): string {
  const baseUrl = import.meta.env.BASE_URL || "/";
  const slug = path.replace(/^\//, "");
  const apiPath = baseUrl.endsWith("/") ? slug : `/${slug}`;
  return `${baseUrl}${apiPath}`;
}


function parseFetchedAt(response: Response, receivedAt: number): number {
  const raw = response.headers.get("X-Fetched-At");
  const fetched = raw == null || raw === "" ? NaN : Number(raw);
  if (!Number.isFinite(fetched) || fetched <= 0) return receivedAt;

  const dateMs = Date.parse(response.headers.get("Date") ?? "");
  if (!Number.isFinite(dateMs)) return Math.min(fetched, receivedAt);

  const ageSec = Number(response.headers.get("Age"));
  const serverNow = dateMs + (Number.isFinite(ageSec) ? ageSec * 1000 : 0);
  return receivedAt - Math.max(0, serverNow - fetched);
}

export function createLiveResource<T>(options: LiveResourceOptions<T>) {
  const {
    key,
    url,
    validate,
    freshMs,
    pollMs,
    maxAgeMs = DEFAULT_MAX_AGE_MS,
    onFetch,
    onChange,
    isUsable,
    snapshotUrl,
  } = options;
  const staleAfterMs = options.staleAfterMs ?? freshMs;
  const href = buildApiUrl(url);

  const SERVER_SNAPSHOT: LiveSnapshot<T> = Object.freeze({
    data: null,
    loading: true,
    error: null,
    fetchedAt: null,
  });
  let data: T | null = null;
  let dataIsUsable = false;
  let fetchedAt = 0;
  let lastBody: string | null = null;
  let persistedAt = 0;
  let diskBooted = false;
  let inflight: Promise<T> | null = null;
  let buildSnapshot: Promise<boolean> | null = null;
  let snapshot: LiveSnapshot<T> = SERVER_SNAPSHOT;

  function bootFromDisk() {
    if (diskBooted || typeof window === "undefined") return;
    diskBooted = true;
    const disk = getPersistentEntry<T>(key, maxAgeMs);
    if (!disk) return;
    data = disk.data;
    dataIsUsable = isUsable ? isUsable(disk.data) : true;
    fetchedAt = disk.timestamp;
    snapshot = { data, loading: false, error: null, fetchedAt };
  }

  const listeners = new Set<Listener<T>>();
  let liveRefreshStarted = false;
  let lastPollAt = 0;
  let intervalId: number | null = null;
  let staleRetryIndex = 0;
  let staleRetryTimer: number | null = null;

  function emit() {
    for (const listener of listeners) listener(snapshot);
  }

  function setSnapshot(patch: Partial<LiveSnapshot<T>>) {
    snapshot = { ...snapshot, ...patch };
    emit();
  }

  function clearStaleRetry() {
    if (staleRetryTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(staleRetryTimer);
    }
    staleRetryTimer = null;
  }

  function noteFetchedAt(at: number) {
    if (Date.now() - at < staleAfterMs) {
      staleRetryIndex = 0;
      clearStaleRetry();
      return;
    }
    if (typeof window === "undefined") return;
    if (staleRetryIndex >= STALE_RETRY_MS.length) return;
    if (staleRetryTimer !== null) return;

    const delay =
      staleRetryIndex === 0
        ? STALE_RETRY_MS[0]
        : STALE_RETRY_MS[1] - STALE_RETRY_MS[0];
    staleRetryIndex += 1;
    staleRetryTimer = window.setTimeout(() => {
      staleRetryTimer = null;
      void load({ force: true, cache: "no-cache", bypassCdn: true }).catch(() => {});
    }, delay);
  }

  function read(): T | null {
    bootFromDisk();
    return data;
  }

  async function load(opts?: {
    force?: boolean;
    cache?: RequestCache;
    bypassCdn?: boolean;
  }): Promise<T> {
    const force = opts?.force === true;
    const now = Date.now();

    if (!force && data !== null && now - fetchedAt < freshMs) return data;
    if (inflight) return inflight;

    onFetch?.();

    inflight = (async () => {
      const fetchUrl = opts?.bypassCdn
        ? `${href}${href.includes("?") ? "&" : "?"}_=${Date.now()}`
        : href;
      const response = await fetch(fetchUrl, {
        headers: { Accept: "application/json" },
        cache: opts?.cache,
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const body = await response.text();
      const parsed = validate(JSON.parse(body));
      const degraded =
        DEGRADED_CACHE_STATUSES.has(
          response.headers.get("X-Cache-Status") ?? "",
        ) || (isUsable ? !isUsable(parsed) : false);

      if (degraded && data !== null && dataIsUsable) {
        setSnapshot({ loading: false, error: null });
        return data;
      }

      const at = parseFetchedAt(response, Date.now());
      if (data !== null && dataIsUsable && at + OLDER_TOLERANCE_MS < fetchedAt) {
        noteFetchedAt(at);
        setSnapshot({ loading: false, error: null });
        return data;
      }
      const unchanged = !degraded && data !== null && body === lastBody;
      const changed = !degraded && lastBody !== null && body !== lastBody;
      if (!degraded) lastBody = body;
      if (!unchanged) {
        data = parsed;
        dataIsUsable = !degraded;
      }
      fetchedAt = Math.max(fetchedAt, at);
      if (!degraded) {
        if (!unchanged || Date.now() - persistedAt >= PERSIST_MIN_GAP_MS) {
          setPersistentCache(key, data, fetchedAt);
          persistedAt = Date.now();
        }
        noteFetchedAt(at);
      }
      setSnapshot({ data, loading: false, error: null, fetchedAt });
      if (changed && data !== null) onChange?.(data);
      return data as T;
    })();

    try {
      return await inflight;
    } finally {
      inflight = null;
    }
  }

  function loadBuildSnapshot(): Promise<boolean> {
    if (!snapshotUrl || typeof window === "undefined") return Promise.resolve(false);
    buildSnapshot ??= (async () => {
      try {
        const response = await fetch(buildApiUrl(snapshotUrl), {
          headers: { Accept: "application/json" },
        });
        if (!response.ok) return false;
        const body = (await response.json()) as { fetchedAt?: number; data?: unknown };
        if (body.data == null) return false;
        const parsed = validate(body.data);
        if (isUsable && !isUsable(parsed)) return false;
        if (data !== null && dataIsUsable) return true;
        data = parsed;
        dataIsUsable = true;
        fetchedAt = Number(body.fetchedAt) || 0;
        setSnapshot({ data: parsed, loading: false, error: null, fetchedAt });
        return true;
      } catch {
        return false;
      }
    })().then((ok) => {
      if (!ok) buildSnapshot = null;
      return ok;
    });
    return buildSnapshot;
  }

  async function revalidate(silent: boolean, force = false): Promise<T> {
    if (!silent || data === null) {
      setSnapshot({ loading: data === null, error: null });
    }

    try {
      const result = await load(force ? { force: true, cache: "no-cache" } : undefined);
      if (!dataIsUsable) await loadBuildSnapshot();
      return data ?? result;
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : "Failed to load resource";
      if (data !== null && dataIsUsable) {
        setSnapshot({ data, loading: false, error: null });
        return data;
      }
      if (await loadBuildSnapshot()) return data as T;
      if (data !== null) {
        setSnapshot({ data, loading: false, error: null });
        return data;
      }
      setSnapshot({ data: null, loading: false, error: message, fetchedAt: null });
      throw err;
    }
  }

  function retry(): Promise<T> {
    return revalidate(false, true);
  }

  function poll(minGapMs: number) {
    const now = Date.now();
    if (minGapMs > 0 && now - lastPollAt < minGapMs) return;
    lastPollAt = now;
    void revalidate(true).catch(() => {});
  }

  function onVisibility() {
    if (document.visibilityState !== "visible") return;
    poll(Math.min(VISIBILITY_MIN_GAP_MS, pollMs));
  }

  function startLiveRefresh() {
    if (liveRefreshStarted || typeof window === "undefined") return;
    liveRefreshStarted = true;
    intervalId = window.setInterval(() => {
      if (document.visibilityState === "visible") poll(0);
    }, pollMs);
    document.addEventListener("visibilitychange", onVisibility);
  }

  function stopLiveRefresh() {
    if (!liveRefreshStarted) return;
    liveRefreshStarted = false;
    if (intervalId !== null) {
      window.clearInterval(intervalId);
      intervalId = null;
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibility);
    }
    clearStaleRetry();
    staleRetryIndex = 0;
  }

  function subscribe(listener: Listener<T>): () => void {
    bootFromDisk();
    const isFirst = listeners.size === 0;
    listeners.add(listener);
    listener(snapshot);

    if (isFirst) {
      void revalidate(false).catch(() => {});
      startLiveRefresh();
    }

    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) stopLiveRefresh();
    };
  }

  function getSnapshot(): LiveSnapshot<T> {
    return snapshot;
  }

  function getServerSnapshot(): LiveSnapshot<T> {
    return SERVER_SNAPSHOT;
  }

  return { read, load, retry, subscribe, getSnapshot, getServerSnapshot };
}
