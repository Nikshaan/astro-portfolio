import type { VisitedPlace } from "../../data/visitedPlaces";

export interface ProjectedPlace {
  place: VisitedPlace;
  x: number;
  y: number;
}

export interface PinCluster {
  id: string;
  x: number;
  y: number;
  places: VisitedPlace[];
  hitRadius: number;
}

export const CLUSTER_MERGE_PX = 12;
const MIN_HIT_PX = 6;
const MAX_HIT_PX = 14;

export function clusterPins(
  points: ProjectedPlace[],
  scale: number,
  mergePx = CLUSTER_MERGE_PX,
): PinCluster[] {
  const n = points.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };

  const limit = mergePx / scale;
  const limitSq = limit * limit;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dx = points[i].x - points[j].x;
      const dy = points[i].y - points[j].y;
      if (dx * dx + dy * dy < limitSq) parent[find(i)] = find(j);
    }
  }

  const groups = new Map<number, ProjectedPlace[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const group = groups.get(root);
    if (group) group.push(points[i]);
    else groups.set(root, [points[i]]);
  }

  const clusters = Array.from(groups.values()).map((members) => {
    let sx = 0;
    let sy = 0;
    for (const m of members) {
      sx += m.x;
      sy += m.y;
    }
    return {
      id: members.map((m) => m.place.name).join("|"),
      x: sx / members.length,
      y: sy / members.length,
      places: members.map((m) => m.place),
      hitRadius: MAX_HIT_PX / scale,
    };
  });

  for (let i = 0; i < clusters.length; i++) {
    let nearest = Infinity;
    for (let j = 0; j < clusters.length; j++) {
      if (i === j) continue;
      const dx = clusters[i].x - clusters[j].x;
      const dy = clusters[i].y - clusters[j].y;
      nearest = Math.min(nearest, Math.sqrt(dx * dx + dy * dy));
    }
    const halfPx = (nearest * scale) / 2;
    clusters[i].hitRadius =
      Math.min(MAX_HIT_PX, Math.max(MIN_HIT_PX, halfPx)) / scale;
  }

  return clusters;
}
