import { createMusicRoute } from "../../lib/musicRoute";
import {
  calendarWeeks,
  topArtists,
  weeklyPlayMatrix,
  type HeatmapWeek,
  type Timeline,
} from "../../lib/musicTimeline";

export const prerender = false;

export type RadialHeatmapWeek = HeatmapWeek;

export interface RadialHeatmapArtist {
  name: string;
  plays: number[];
}

export interface RadialHeatmapResult {
  weeks: RadialHeatmapWeek[];
  artists: RadialHeatmapArtist[];
}

const TARGET_WEEKS = 52;
const TOP_N = 10;

function buildResult(timeline: Timeline): RadialHeatmapResult {
  const nowMs = Date.now();
  const weeks = calendarWeeks(nowMs, TARGET_WEEKS);
  const rankingStart = weeks[0]?.from ?? Math.floor(nowMs / 1000);
  const artists = topArtists(timeline, rankingStart, TOP_N);
  const matrix = weeklyPlayMatrix(timeline, weeks, artists);

  return {
    weeks,
    artists: artists.map((a, i) => ({ name: a.name, plays: matrix[i] })),
  };
}

export const GET = createMusicRoute("music-radial-heatmap", buildResult);
