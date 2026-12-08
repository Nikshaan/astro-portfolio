import { createServer } from "node:http";
import { randomBytes } from "node:crypto";

const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID;
const CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET;
const PORT = 8888;
const REDIRECT_URI = `http://127.0.0.1:${PORT}/callback`;
const SCOPE = "user-read-recently-played";

if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error("SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET must be set");
  process.exit(1);
}

const state = randomBytes(16).toString("hex");
const authorizeUrl =
  "https://accounts.spotify.com/authorize?" +
  new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: "code",
    redirect_uri: REDIRECT_URI,
    scope: SCOPE,
    state,
  });

async function exchange(code) {
  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT_URI,
    }),
  });
  const json = await res.json();
  if (!res.ok || !json.refresh_token) {
    throw new Error(`Token exchange failed: HTTP ${res.status} ${JSON.stringify(json)}`);
  }
  const check = await fetch("https://api.spotify.com/v1/me/player/recently-played?limit=1", {
    headers: { Authorization: `Bearer ${json.access_token}` },
  });
  const sample = check.ok ? await check.json() : null;
  return { refreshToken: json.refresh_token, checkStatus: check.status, sample };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", REDIRECT_URI);
  if (url.pathname !== "/callback") {
    res.writeHead(404).end();
    return;
  }
  if (url.searchParams.get("state") !== state) {
    res.writeHead(400).end("State mismatch");
    return;
  }
  const error = url.searchParams.get("error");
  const code = url.searchParams.get("code");
  if (error || !code) {
    res.writeHead(400).end(`Authorization failed: ${error ?? "no code"}`);
    console.error(`Authorization failed: ${error ?? "no code"}`);
    server.close();
    return;
  }
  try {
    const { refreshToken, checkStatus, sample } = await exchange(code);
    res.writeHead(200, { "Content-Type": "text/plain" }).end(
      "Done. You can close this tab and return to the terminal.",
    );
    const last = sample?.items?.[0];
    console.log(`\nrecently-played check: HTTP ${checkStatus}`);
    if (last) {
      console.log(`latest play: ${last.track?.artists?.[0]?.name} - ${last.track?.name} at ${last.played_at}`);
    }
    console.log(`\nSPOTIFY_REFRESH_TOKEN=${refreshToken}\n`);
  } catch (err) {
    res.writeHead(500).end("Token exchange failed; see terminal.");
    console.error(String(err));
  } finally {
    server.close();
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Add this Redirect URI to your Spotify app first: ${REDIRECT_URI}`);
  console.log(`Then open this URL and approve access:\n\n${authorizeUrl}\n`);
});
