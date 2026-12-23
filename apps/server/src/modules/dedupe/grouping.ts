import type { DuplicateKind } from '@tvm/shared';

export interface QualityInfo {
  id: number;
  durationSec?: number | null;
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

/** 길이 표기의 오차를 넘어 실제로 더 긴 영상이라고 볼 차이 */
const LONGER_SEC = 1;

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

  const freeNeighbors = (id: number) => [...adjacency.get(id)!.keys()].filter((other) => !assigned.has(other)).length;
  /**
   * 앞을 자른 사본과 뒤를 자른 사본은 서로 일치하지 않는다. 화질이 조금 높은 사본이 대표가 되면 다른 사본이 묶음에서 빠지므로,
   * 해상도가 같고 더 길면서 더 많은 영상과 일치하는 원본이 있으면 그 영상을 대표로 한다.
   */
  const findOriginal = (id: number): number => {
    const own = videos.get(id)!;
    let best = id;
    let bestCount = freeNeighbors(id);
    for (const otherId of adjacency.get(id)!.keys()) {
      const other = videos.get(otherId)!;
      if (assigned.has(otherId) || !own.durationSec || !other.durationSec) continue;
      if (other.width !== own.width || other.height !== own.height || other.durationSec - own.durationSec <= LONGER_SEC) continue;
      const count = freeNeighbors(otherId);
      if (count > bestCount) [best, bestCount] = [otherId, count];
    }
    return best;
  };

  // 원본을 대표로 삼으면 처음 고른 영상이 남을 수 없으므로(서로 일치함) 한 번씩만 돌면 된다.
  for (const candidateId of orderedIds) {
    if (assigned.has(candidateId)) continue;
    const repId = findOriginal(candidateId);
    const neighbors = adjacency.get(repId)!;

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

