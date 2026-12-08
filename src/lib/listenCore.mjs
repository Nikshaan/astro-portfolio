export const LISTENBRAINZ_API = "https://api.listenbrainz.org/1";
export const USER_AGENT = "nikshaan.dev-portfolio/1.0 ( https://nikshaan.dev )";

const MIN_TRACK_SEC = 30;
const MIN_PLAY_FRACTION = 0.4;
const MAX_REQUIRED_PLAY_SEC = 240;
const SAME_PLAY_TOLERANCE_SEC = 5;

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}

function positiveNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function hashKey(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function primaryArtist(meta) {
  const names = meta?.additional_info?.artist_names;
  if (Array.isArray(names) && clean(names[0])) return clean(names[0]);

  const full = clean(meta?.artist_name);
  const credit = clean(meta?.mbid_mapping?.artists?.[0]?.artist_credit_name);
  if (credit && full.toLowerCase().startsWith(credit.toLowerCase())) {
    return full.slice(0, credit.length);
  }
  const comma = full.indexOf(", ");
  return comma > 0 ? full.slice(0, comma) : full;
}

export function fromListenBrainz(listen) {
  const meta = listen?.track_metadata;
  const ts = Number(listen?.listened_at);
  const artist = primaryArtist(meta);
  if (!Number.isFinite(ts) || !artist) return null;

  const info = meta?.additional_info ?? {};
  const playedMs = info.ms_played;
  const mbid = clean(meta?.mbid_mapping?.artists?.[0]?.artist_mbid);
  return {
    ts,
    artist,
    track: clean(meta?.track_name),
    album: clean(meta?.release_name),
    durationSec: positiveNumber(info.duration_ms) / 1000,
    playedSec:
      playedMs != null && Number.isFinite(Number(playedMs))
        ? Number(playedMs) / 1000
        : null,
    mbid,
  };
}

export function fromSpotify(item) {
  const ts = Math.floor(Date.parse(item?.played_at) / 1000);
  const track = item?.track;
  const artist = clean(track?.artists?.[0]?.name);
  if (!Number.isFinite(ts) || !artist) return null;
  return {
    ts,
    artist,
    track: clean(track?.name),
    album: clean(track?.album?.name),
    durationSec: positiveNumber(track?.duration_ms) / 1000,
    playedSec: null,
    mbid: "",
  };
}

function countsAsScrobble(listen, gapSec) {
  const dur = listen.durationSec;
  if (dur > 0 && dur < MIN_TRACK_SEC) return false;
  const played = listen.playedSec ?? (dur > 0 ? Math.min(dur, gapSec) : gapSec);
  const required =
    dur > 0 ? Math.min(dur * MIN_PLAY_FRACTION, MAX_REQUIRED_PLAY_SEC) : MIN_TRACK_SEC;
  return played >= required;
}

export function qualifyingListens(listens) {
  const sorted = [...listens].sort((a, b) => a.ts - b.ts);
  const seen = new Set();
  const out = [];
  let prevTs = Number.NEGATIVE_INFINITY;
  for (const listen of sorted) {
    const key = `${listen.ts}|${listen.track.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const gap = listen.ts - prevTs;
    prevTs = listen.ts;
    if (countsAsScrobble(listen, gap)) out.push(listen);
  }
  return out;
}

export function mergeRecent(history, recent) {
  if (!recent.length) return history;
  const recentTimes = new Map();
  for (const l of recent) {
    const key = l.track.toLowerCase();
    const times = recentTimes.get(key);
    if (times) times.push(l.ts);
    else recentTimes.set(key, [l.ts]);
  }
  const kept = history.filter((l) => {
    const times = recentTimes.get(l.track.toLowerCase());
    return !times || !times.some((ts) => Math.abs(ts - l.ts) <= SAME_PLAY_TOLERANCE_SEC);
  });
  return kept.concat(recent);
}

export function totalsKeys(listen) {
  const artist = listen.artist.toLowerCase();
  return {
    artist: hashKey(artist),
    track: hashKey(`${artist}\u0000${listen.track.toLowerCase()}`),
    album: listen.album ? hashKey(`${artist}\u0000${listen.album.toLowerCase()}`) : 0,
  };
}
