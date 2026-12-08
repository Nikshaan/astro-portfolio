import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { fetchListensRange } from "./lib/listenbrainz.mjs";
import { qualifyingListens, totalsKeys } from "../src/lib/listenCore.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_FILE = join(ROOT, "src", "generated", "musicSnapshot.json");
const CACHE_FILE = join(ROOT, "node_modules", ".cache", "music-snapshot", "musicSnapshot.json");

const ROLLING_DAYS = 365;
const MIN_PLAYS_RATIO = 0.5;
const ON_CI = Boolean(process.env.VERCEL || process.env.CI);

function writeAtomic(file, contents) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, contents);
  renameSync(tmp, file);
}

function readCachedSnapshot() {
  try {
    if (!existsSync(CACHE_FILE)) return null;
    const parsed = JSON.parse(readFileSync(CACHE_FILE, "utf8"));
    return parsed?.totals?.plays > 0 && Array.isArray(parsed.scrobbles) ? parsed : null;
  } catch {
    return null;
  }
}

function buildTotals(scrobbles) {
  const tracks = new Set();
  const artists = new Set();
  const albums = new Set();
  for (const s of scrobbles) {
    const keys = totalsKeys(s);
    tracks.add(keys.track);
    artists.add(keys.artist);
    if (keys.album) albums.add(keys.album);
  }
  return {
    plays: scrobbles.length,
    tracks: [...tracks],
    artists: [...artists],
    albums: [...albums],
  };
}

function encodeSnapshot(scrobbles, mbidByArtist, fromSec, toSec, totals) {
  const artistIndex = new Map();
  const artists = [];
  const artistMbids = [];
  const encoded = [];
  for (const { ts, artist } of scrobbles) {
    let idx = artistIndex.get(artist);
    if (idx === undefined) {
      idx = artists.length;
      artistIndex.set(artist, idx);
      artists.push(artist);
      artistMbids.push(mbidByArtist.get(artist.toLowerCase()) ?? "");
    }
    encoded.push([ts, idx]);
  }
  return { artists, artistMbids, scrobbles: encoded, fromSec, toSec, generatedAt: Date.now(), totals };
}

function emptySnapshot() {
  return encodeSnapshot([], new Map(), 0, 0, { plays: 0, tracks: [], artists: [], albums: [] });
}

async function fetchSnapshot(username, token) {
  const toSec = Math.floor(Date.now() / 1000);
  const fromSec = toSec - ROLLING_DAYS * 86_400;
  const history = await fetchListensRange(username, token, 0, toSec);
  const mbidByArtist = new Map();
  for (const l of history) {
    if (l.mbid) mbidByArtist.set(l.artist.toLowerCase(), l.mbid);
  }
  const scrobbles = qualifyingListens(history);
  const recent = scrobbles.filter((s) => s.ts >= fromSec);
  console.log(
    `[music-snapshot] ${history.length} listens, ${scrobbles.length} scrobbles all-time, ${recent.length} in the last ${ROLLING_DAYS} days`,
  );
  return encodeSnapshot(recent, mbidByArtist, fromSec, toSec, buildTotals(scrobbles));
}

async function main() {
  const username = process.env.LISTENBRAINZ_USERNAME;
  const token = process.env.LISTENBRAINZ_TOKEN || "";
  const cached = readCachedSnapshot();

  if (!username) {
    if (ON_CI) {
      console.error("[music-snapshot] LISTENBRAINZ_USERNAME is not set");
      process.exit(1);
    }
    console.warn("[music-snapshot] LISTENBRAINZ_USERNAME not set, writing empty snapshot");
    writeAtomic(OUT_FILE, JSON.stringify(emptySnapshot()));
    return;
  }

  let snapshot = null;
  try {
    snapshot = await fetchSnapshot(username, token);
    const cachedPlays = cached?.totals?.plays ?? 0;
    if (cachedPlays > 0 && snapshot.totals.plays < cachedPlays * MIN_PLAYS_RATIO) {
      throw new Error(
        `fetched ${snapshot.totals.plays} plays but the last good snapshot had ${cachedPlays}; refusing a likely partial response`,
      );
    }
    writeAtomic(CACHE_FILE, JSON.stringify(snapshot));
  } catch (err) {
    console.warn(`[music-snapshot] fetch failed: ${String(err)}`);
    snapshot = null;
  }

  if (!snapshot && cached) {
    const ageHours = ((Date.now() - cached.generatedAt) / 3_600_000).toFixed(1);
    console.warn(`[music-snapshot] using last good snapshot from ${ageHours} h ago`);
    snapshot = cached;
  }

  if (!snapshot) {
    if (ON_CI) {
      console.error("[music-snapshot] no usable snapshot; failing the build so the live deployment stays up");
      process.exit(1);
    }
    console.warn("[music-snapshot] writing empty snapshot for local development");
    snapshot = emptySnapshot();
  }

  writeAtomic(OUT_FILE, JSON.stringify(snapshot));
}

await main();
