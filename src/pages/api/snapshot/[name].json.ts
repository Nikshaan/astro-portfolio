import type { APIRoute, APIContext } from "astro";
import { GET as githubContributions } from "../github-contributions";
import { GET as ossContributions } from "../oss-contributions";
import { GET as musicStats } from "../music-stats";
import { GET as musicRadialHeatmap } from "../music-radial-heatmap";

export const prerender = true;

const SOURCES: Record<string, APIRoute> = {
  "github-contributions": githubContributions,
  "oss-contributions": ossContributions,
  "music-stats": musicStats,
  "music-radial-heatmap": musicRadialHeatmap,
};

const USABLE_STATUSES = new Set(["MISS", "HIT", "STALE", "FRESH", "DEDUPED"]);

export function getStaticPaths() {
  return Object.keys(SOURCES).map((name) => ({ params: { name } }));
}

export const GET: APIRoute = async (context) => {
  const name = context.params.name ?? "";
  const source = SOURCES[name];
  let body: { fetchedAt: number; data: unknown } = { fetchedAt: 0, data: null };

  if (source) {
    try {
      const request = new Request(`https://snapshot.local/api/${name}?force=1`);
      const response = await source({
        request,
        url: new URL(request.url),
        params: {},
      } as unknown as APIContext);
      const status = response.headers.get("X-Cache-Status") ?? "";
      if (response.ok && USABLE_STATUSES.has(status)) {
        const fetchedAt = Number(response.headers.get("X-Fetched-At")) || Date.now();
        body = { fetchedAt, data: await response.json() };
      }
    } catch {}
  }

  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
  });
};
