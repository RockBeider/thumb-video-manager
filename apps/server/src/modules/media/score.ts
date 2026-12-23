import type { CoverCandidate } from '@tvm/shared';
import type { Frame } from '../../core/contracts.ts';

const MAX_CANDIDATES = 8;

interface FrameStats {
  /** 평균 밝기 0~255 */
  brightness: number;
  /** 밝기의 표준편차 */
  contrast: number;
  /** 라플라시안의 표준편차. 흐릴수록 작다. */
  sharpness: number;
}

/** low 이하는 0, high 이상은 1 */
const ramp = (value: number, low: number, high: number) => Math.min(1, Math.max(0, (value - low) / (high - low)));

function deviation(sum: number, squares: number, count: number): number {
  return count ? Math.sqrt(Math.max(0, squares / count - (sum / count) ** 2)) : 0;
}

export function measure({ width, height, data }: Frame): FrameStats {
  const count = width * height;
  const luma = new Float32Array(count);
  let sum = 0;
  let squares = 0;
  for (let i = 0; i < count; i++) {
    const y = 0.299 * data[i * 3]! + 0.587 * data[i * 3 + 1]! + 0.114 * data[i * 3 + 2]!;
    luma[i] = y;
    sum += y;
    squares += y * y;
  }

  let edgeSum = 0;
  let edgeSquares = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const edge = 4 * luma[i]! - luma[i - 1]! - luma[i + 1]! - luma[i - width]! - luma[i + width]!;
      edgeSum += edge;
      edgeSquares += edge * edge;
    }
  }
  return {
    brightness: sum / count,
    contrast: deviation(sum, squares, count),
    sharpness: deviation(edgeSum, edgeSquares, Math.max(0, width - 2) * Math.max(0, height - 2)),
  };
}

/** 장면마다 0~1 점수를 매긴다. 선명도는 영상마다 기준이 달라 같은 영상의 가장 선명한 장면과 비교한다. */
export function scoreFrames(frames: Frame[]): CoverCandidate[] {
  const stats = frames.map(measure);
  const sharpest = Math.max(1, ...stats.map((s) => s.sharpness));
  return frames.map(({ timeSec }, i) => {
    const { brightness, contrast, sharpness } = stats[i]!;
    const exposure = ramp(brightness, 16, 60) * ramp(255 - brightness, 8, 50);
    const score = exposure * ramp(contrast, 5, 50) * (0.2 + 0.8 * (sharpness / sharpest));
    return { timeSec, score: Math.round(score * 1000) / 1000 };
  });
}

/** 점수순으로 최대 8개. 서로 가까운 장면은 하나만 고르고, 쓸 만한 장면이 없으면 그중 최선 하나를 준다. */
export function pickCandidates(scored: CoverCandidate[], durationSec: number): CoverCandidate[] {
  const minGap = durationSec / (MAX_CANDIDATES * 2);
  const sorted = scored.toSorted((a, b) => b.score - a.score || a.timeSec - b.timeSec);
  const picked: CoverCandidate[] = [];
  for (const candidate of sorted) {
    if (picked.length === MAX_CANDIDATES) break;
    if (picked.length && candidate.score === 0) break;
    if (picked.every((p) => Math.abs(p.timeSec - candidate.timeSec) >= minGap)) picked.push(candidate);
  }
  return picked;
}
