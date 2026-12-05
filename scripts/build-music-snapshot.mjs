import { writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { fetchListensRange } from "./lib/listenbrainz.mjs";

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "generated");
const OUT_FILE = join(OUT_DIR, "musicSnapshot.json");

const ROLLING_DAYS = 365;

function writeSnapshot(listens, fromSec, toSec) {
  const artistIndex = new Map();
  const artists = [];
  const artistMbids = [];
  const encoded = [];
  for (const { ts, artist, mbid } of listens) {
    let idx = artistIndex.get(artist);
    if (idx === undefined) {
      idx = artists.length;
      artistIndex.set(artist, idx);
      artists.push(artist);
      artistMbids.push("");
    }
    if (mbid && !artistMbids[idx]) artistMbids[idx] = mbid;
    encoded.push([ts, idx]);
  }
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(
    OUT_FILE,
    JSON.stringify({
      artists,
      artistMbids,
      scrobbles: encoded,
      fromSec,
      toSec,
      generatedAt: Date.now(),
    }),
  );
}

async function main() {
  const username = process.env.LISTENBRAINZ_USERNAME;
  const token = process.env.LISTENBRAINZ_TOKEN || "";

  if (!username) {
    console.warn("[music-snapshot] LISTENBRAINZ_USERNAME not set, writing empty snapshot");
    writeSnapshot([], 0, 0);
    return;
  }

  const toSec = Math.floor(Date.now() / 1000);
  const fromSec = toSec - ROLLING_DAYS * 86_400;

  try {
    const listens = await fetchListensRange(username, token, fromSec, toSec);
    writeSnapshot(listens, fromSec, toSec);
    console.log(`[music-snapshot] wrote ${listens.length} listens`);
  } catch (err) {
    console.warn(`[music-snapshot] fetch failed, writing empty snapshot: ${String(err)}`);
    writeSnapshot([], 0, 0);
  }
}

await main();
