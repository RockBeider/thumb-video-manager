import type { DuplicateKind } from '@tvm/shared';

export interface QualityInfo {
  id: number;
  width: number | null;
  height: number | null;
  bitRate: number | null;
  sizeBytes: number;
}

export interface SimilarityEdge {
  videoA: number;
  videoB: number;
  similarity: number;
}

export interface BuiltMember {
  videoId: number;
  similarity: number;
  isRepresentative: boolean;
}

export interface BuiltGroup {
  kind: DuplicateKind;
  members: BuiltMember[];
}

export function pairKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

/** 해상도, 비트레이트, 용량 순으로 큰 영상이 앞에 오도록 정렬한다. */
export function compareQualityDesc(a: QualityInfo, b: QualityInfo): number {
  const areaDiff = (b.width ?? 0) * (b.height ?? 0) - (a.width ?? 0) * (a.height ?? 0);
  if (areaDiff !== 0) return areaDiff;
  const bitRateDiff = (b.bitRate ?? 0) - (a.bitRate ?? 0);
  if (bitRateDiff !== 0) return bitRateDiff;
  const sizeDiff = b.sizeBytes - a.sizeBytes;
  if (sizeDiff !== 0) return sizeDiff;
  return a.id - b.id;
}

/** 대표 영상과 직접 비교해 기준을 넘은 영상만 한 묶음으로 넣어 연쇄 묶임을 막는다. */
export function groupByRepresentative(
  kind: DuplicateKind,
  videos: ReadonlyMap<number, QualityInfo>,
  edges: readonly SimilarityEdge[],
  threshold: number,
  ignoredPairs: ReadonlySet<string>,
): BuiltGroup[] {
  const adjacency = new Map<number, Map<number, number>>();
  const addEdge = (from: number, to: number, sim: number) => {
    let neighbors = adjacency.get(from);
    if (!neighbors) {
      neighbors = new Map();
      adjacency.set(from, neighbors);
    }
    const prev = neighbors.get(to);
    if (prev === undefined || sim > prev) neighbors.set(to, sim);
  };

  for (const edge of edges) {
    if (edge.videoA === edge.videoB || edge.similarity < threshold) continue;
    if (!videos.has(edge.videoA) || !videos.has(edge.videoB)) continue;
    if (ignoredPairs.has(pairKey(edge.videoA, edge.videoB))) continue;
    addEdge(edge.videoA, edge.videoB, edge.similarity);
    addEdge(edge.videoB, edge.videoA, edge.similarity);
  }

  const orderedIds = [...adjacency.keys()].sort((idA, idB) => compareQualityDesc(videos.get(idA)!, videos.get(idB)!));
  const assigned = new Set<number>();
  const groups: BuiltGroup[] = [];

  for (const repId of orderedIds) {
    if (assigned.has(repId)) continue;
    const neighbors = adjacency.get(repId);
    if (!neighbors) continue;

    const matched: { videoId: number; similarity: number }[] = [];
    for (const [otherId, sim] of neighbors) {
      if (assigned.has(otherId) || sim < threshold) continue;
      matched.push({ videoId: otherId, similarity: sim });
    }
    if (matched.length === 0) continue;

    matched.sort((a, b) => compareQualityDesc(videos.get(a.videoId)!, videos.get(b.videoId)!));
    assigned.add(repId);
    const members: BuiltMember[] = [{ videoId: repId, similarity: 1, isRepresentative: true }];
    for (const item of matched) {
      assigned.add(item.videoId);
      members.push({ videoId: item.videoId, similarity: item.similarity, isRepresentative: false });
    }
    groups.push({ kind, members });
  }

  return groups;
}

