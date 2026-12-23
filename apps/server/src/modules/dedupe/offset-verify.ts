import type { Video } from '@tvm/shared';
import type { AppDeps } from '../../core/contracts.ts';
import { computeFrameHash, hashSimilarity } from './phash.ts';

const MAX_TRIM_DIFF_SEC = 60;
const MIN_OVERLAP_RATIO = 0.5;
const MAX_VERIFY_POINTS = 16;
const ANCHOR_MIN_SIM = 0.7;
const CLOSE_SCORE_GAP = 0.08;
const EDGE_MARGIN_SEC = 0.05;

export interface HashData {
  timesSec: number[];
  hi: Uint32Array;
  lo: Uint32Array;
}

interface Anchor {
  timeSec: number;
  hash: bigint;
}

function toBigIntHash(hi: number, lo: number): bigint {
  return (BigInt(hi) << 32n) | BigInt(lo);
}

function collectValidAnchors(data: HashData): Anchor[] {
  const count = Math.min(data.timesSec.length, data.hi.length, data.lo.length);
  const anchors: Anchor[] = [];
  for (let i = 0; i < count; i++) {
    const h = data.hi[i]!;
    const l = data.lo[i]!;
    if (h === 0 && l === 0) continue;
    anchors.push({ timeSec: data.timesSec[i]!, hash: toBigIntHash(h, l) });
  }
  return anchors;
}

function pickEvenly<T>(items: readonly T[], maxCount: number): T[] {
  if (items.length <= maxCount) return [...items];
  const result: T[] = [];
  for (let i = 0; i < maxCount; i++) {
    const idx = Math.floor(((i + 0.5) * items.length) / maxCount);
    result.push(items[idx]!);
  }
  return result;
}

/** 앞뒤가 조금 잘린 영상 쌍에 대해 extractAt으로 시간 차이를 찾아 유사도를 재확인한다. */
export async function verifyTrimmedPair(
  deps: AppDeps,
  longVideo: Video,
  shortVideo: Video,
  _longHash: HashData,
  shortHash: HashData,
  hintDelta: number | null,
  signal: AbortSignal,
): Promise<number | null> {
  const dLong = longVideo.durationSec;
  const dShort = shortVideo.durationSec;
  if (dLong === null || dShort === null || dLong <= 0 || dShort <= 0) return null;

  const diff = dLong - dShort;
  if (diff < -0.5 || diff > MAX_TRIM_DIFF_SEC) return null;

  const validAnchors = collectValidAnchors(shortHash);
  if (validAnchors.length === 0) return null;

  const size = Math.min(240, Math.max(64, deps.settings.get().tileSize));
  const probes = pickEvenly(validAnchors, 3);
  const lastMs = (dLong - EDGE_MARGIN_SEC) * 1000;
  const cache = new Map<number, bigint>();
  const timeAt = (anchor: Anchor, delta: number) => Math.round((anchor.timeSec + delta) * 1000);

  // 후보별로 프로세스를 띄우지 않고 필요한 시각을 모은다. 탐색한 장면은 최종 비교에도 재사용한다.
  async function score(anchors: Anchor[], deltas: number[], minPairs: number) {
    const needed = new Set<number>();
    for (const delta of deltas) {
      for (const anchor of anchors) {
        const ms = timeAt(anchor, delta);
        if (ms >= EDGE_MARGIN_SEC * 1000 && ms <= lastMs && !cache.has(ms)) needed.add(ms);
      }
    }
    signal.throwIfAborted();
    if (needed.size) {
      const frames = await deps.frames.extractAt(longVideo, [...needed].map(ms => ms / 1000), { size, signal });
      for (const frame of frames) cache.set(Math.round(frame.timeSec * 1000), computeFrameHash(frame));
    }
    return deltas.map(delta => {
      let sum = 0;
      let count = 0;
      for (const anchor of anchors) {
        const hash = cache.get(timeAt(anchor, delta));
        if (!hash) continue;
        sum += hashSimilarity(hash, anchor.hash);
        count++;
      }
      return { delta, similarity: count >= Math.min(anchors.length, minPairs) ? sum / count : 0 };
    }).sort((a, b) => b.similarity - a.similarity);
  }

  try {
    const candidates = new Set([0, Math.max(0, diff)]);
    if (hintDelta !== null) candidates.add(hintDelta);
    if (diff <= 1) {
      for (const d of [-3, -2, -1, -0.5, 0.5, 1, 2, 3]) candidates.add(d);
    } else {
      for (let d = 1; d < diff; d++) candidates.add(d);
    }
    let ranked = await score(probes, [...candidates], 2);
    if (ranked[0]!.similarity < deps.settings.get().similarityThreshold) {
      const refined = new Set<number>();
      for (const { delta } of ranked.slice(0, 3)) {
        for (const step of [-0.5, -0.25, 0.25, 0.5]) {
          const d = delta + step;
          if (d >= 0 && d <= diff && !candidates.has(d)) refined.add(d);
        }
      }
      ranked = await score(probes, [...candidates, ...refined], 2);
    }
    const top = ranked[0]!.similarity;
    if (top < ANCHOR_MIN_SIM) return null;
    let best: number | null = null;
    for (const { delta, similarity } of ranked) {
      if (similarity < top - CLOSE_SCORE_GAP) break;
      const start = Math.max(0, -delta);
      const end = Math.min(dShort, dLong - delta);
      const overlap = end - start;
      if (overlap < dShort * MIN_OVERLAP_RATIO || dLong - overlap > MAX_TRIM_DIFF_SEC + 0.5) continue;
      const pool = validAnchors.filter(a => a.timeSec >= start + EDGE_MARGIN_SEC && a.timeSec <= end - EDGE_MARGIN_SEC);
      const verify = pickEvenly(pool, MAX_VERIFY_POINTS);
      if (!verify.length) continue;
      const [result] = await score(verify, [delta], 4);
      if (result && result.similarity > (best ?? 0)) best = result.similarity;
      if (best === 1) break;
    }
    return best;
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}
