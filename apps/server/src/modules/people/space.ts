import type { DatabaseSync } from 'node:sqlite';
import { normalize } from './engine.ts';
import { add, average, fromBlob } from './vector.ts';

/** 공통 성분을 구하는 데 필요한 영상 수. 적으면 몇 사람의 얼굴이 공통 성분으로 잡혀 오히려 구별이 안 된다. */
export const MIN_CENTER_VIDEOS = 50;

/** 마스크를 썼다고 보는 가능성 */
const MASKED = 0.5;
export const isMasked = ({ mask }: { mask: number }) => mask > MASKED;

/** 얼굴을 비교하는 방법. 유사도의 크기가 방법마다 달라 기준값도 함께 둔다. */
export interface FaceSpace {
  /** 얼굴 하나의 특징값이나 여러 얼굴의 평균을 길이가 1인 비교용 벡터로 바꾼다. */
  project(vector: Float32Array, masked: boolean): Float32Array;
  /** 얼굴 수에 따른 등장의 신뢰도 0~1. 두 등장의 유사도에 각각 곱해, 얼굴이 적을수록 더 닮아야 묶이게 한다. */
  trust(faceCount: number): number;
  /** 한 영상 안에서 같은 사람으로 보는 평균 유사도 */
  sameTrack: number;
  /** 영상 사이에서 같은 사람으로 보는 평균 유사도 */
  samePerson: number;
}

const RAW: FaceSpace = { project: normalize, trust: () => 1, sameTrack: 0.45, samePerson: 0.6 };

/**
 * 모델이 모든 얼굴에 비슷하게 주는 성분을 빼고 비교한다. 그대로 비교하면 이 성분 때문에 다른 사람도 닮게 나온다.
 * 마스크를 쓴 얼굴끼리는 마스크 때문에 더 닮으므로 따로 구한다.
 */
export function readSpace(db: DatabaseSync, algo: string): FaceSpace {
  const rows = db
    .prepare('SELECT f.video_id AS video, f.mask, f.embedding FROM faces f JOIN face_scans s ON s.video_id = f.video_id AND s.algo = ? WHERE f.excluded = 0')
    .iterate(algo) as Iterable<{ video: number; mask: number; embedding: Uint8Array }>;
  const sums = { bare: new Map<number, VideoSum>(), masked: new Map<number, VideoSum>() };
  for (const row of rows) {
    const videos = isMasked(row) ? sums.masked : sums.bare;
    const vector = fromBlob(row.embedding);
    const entry = videos.get(row.video);
    if (entry) videos.set(row.video, { sum: add([entry.sum, vector]), count: entry.count + 1 });
    else videos.set(row.video, { sum: vector, count: 1 });
  }
  const bare = toCenter(sums.bare);
  if (!bare) return RAW;
  const masked = toCenter(sums.masked) ?? bare;
  return {
    project(vector, isMaskedFace) {
      const center = isMaskedFace ? masked : bare;
      return normalize(vector.map((value, i) => value - center[i]!));
    },
    trust: (faceCount) => Math.sqrt(faceCount / (faceCount + 5)),
    sameTrack: 0.3,
    samePerson: 0.42,
  };
}

interface VideoSum {
  sum: Float32Array;
  count: number;
}

/** 얼굴이 많은 영상에 치우치지 않도록 영상별 평균을 다시 평균한다. */
const toCenter = (videos: ReadonlyMap<number, VideoSum>) =>
  videos.size < MIN_CENTER_VIDEOS ? null : average([...videos.values()].map(({ sum, count }) => sum.map((value) => value / count)));
