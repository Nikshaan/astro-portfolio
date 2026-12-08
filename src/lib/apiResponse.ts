import { waitUntil } from "@vercel/functions";

export type CdnProfile = "music" | "default" | "stale";

const CDN: Record<CdnProfile, { maxAge: number; sMaxAge: number; swr: number }> = {
  music: { maxAge: 0, sMaxAge: 5, swr: 5 },
  default: { maxAge: 30, sMaxAge: 300, swr: 1800 },
  stale: { maxAge: 0, sMaxAge: 5, swr: 15 },
};

export interface JsonResponseOptions {
  status?: number;
  cacheStatus: string;
  fetchedAt: number;
  cdn: CdnProfile;
  headers?: Record<string, string>;
}

export function jsonResponse(
  data: unknown,
  { status = 200, cacheStatus, fetchedAt, cdn, headers: extra }: JsonResponseOptions,
): Response {
  const headers: Record<string, string> = {
    ...extra,
    "Content-Type": "application/json",
    "X-Cache-Status": cacheStatus,
    "X-Fetched-At": String(fetchedAt),
  };

  if (status >= 400) {
    headers["Cache-Control"] = "no-store";
  } else {
    const { maxAge, sMaxAge, swr } = CDN[cdn];
    headers["Cache-Control"] =
      `public, max-age=${maxAge}, s-maxage=${sMaxAge}, stale-while-revalidate=${swr}`;
  }

  return new Response(JSON.stringify(data), { status, headers });
}

export function keepAlive(task: Promise<unknown>): void {
  waitUntil(task.then(() => undefined, () => undefined));
}

export function logApiError(
  route: string,
  stage: string,
  error: unknown,
  extra?: Record<string, unknown>,
): void {
  console.error(
    JSON.stringify({
      level: "error",
      route,
      stage,
      message: error instanceof Error ? error.message : String(error),
      ...extra,
    }),
  );
}
