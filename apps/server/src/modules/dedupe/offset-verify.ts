import type { Video } from '@tvm/shared';
import type { AppDeps } from '../../core/contracts.ts';
import { computeFrameHash, hashSimilarity } from './phash.ts';

const MAX_TRIM_DIFF_SEC = 60;
const MIN_OVERLAP_RATIO = 0.5;
const MAX_VERIFY_POINTS = 16;
const ANCHOR_EARLY_STOP_SIM = 0.72;
const ANCHOR_MIN_SIM = 0.7;
const TIME_DEDUPE_EPS = 0.15;
const TIME_MATCH_EPS = 0.05;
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

function pickClosest(anchors: readonly Anchor[], targetTime: number, excludeTime?: number): Anchor | null {
  let best: Anchor | null = null;
  let bestDiff = Infinity;
  for (const anchor of anchors) {
    if (excludeTime !== undefined && Math.abs(anchor.timeSec - excludeTime) < 1e-6) continue;
    const diff = Math.abs(anchor.timeSec - targetTime);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = anchor;
    }
  }
  return best;
}

function buildProbeTimes(anchorTime: number, deltas: readonly number[], dLong: number): number[] {
  const maxTime = dLong - EDGE_MARGIN_SEC;
  if (maxTime < EDGE_MARGIN_SEC) return [];
  const raw: number[] = [];
  for (const delta of deltas) {
    const t = anchorTime + delta;
    if (t >= EDGE_MARGIN_SEC && t <= maxTime) raw.push(t);
  }
  raw.sort((a, b) => a - b);
  const deduped: number[] = [];
  for (const t of raw) {
    const prev = deduped[deduped.length - 1];
    if (prev === undefined || t - prev >= TIME_DEDUPE_EPS) deduped.push(t);
  }
  return deduped;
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

  const ref1 = pickClosest(validAnchors, dShort * 0.5);
  if (!ref1) return null;
  const ref2 =
    pickClosest(validAnchors, dShort * 0.3, ref1.timeSec) ??
    pickClosest(validAnchors, dShort * 0.7, ref1.timeSec);

  const candidateDeltas: number[] = [Math.max(0, diff), 0];
  if (hintDelta !== null) candidateDeltas.push(hintDelta);
  if (diff > 1) {
    candidateDeltas.push(-1);
    const step = diff <= 12 ? 1 : diff <= 30 ? 2 : 3;
    for (let d = 0; d <= diff; d += step) candidateDeltas.push(d);
    candidateDeltas.push(diff + 1);
  } else {
    candidateDeltas.push(-3, -2, -1, -0.5, 0, 0.5, 1, 2, 3);
  }

  const size = Math.min(240, Math.max(64, deps.settings.get().tileSize));

  const probeAnchor = async (anchor: Anchor, deltas: readonly number[]): Promise<{ bestDelta: number; bestSim: number }> => {
    const times = buildProbeTimes(anchor.timeSec, deltas, dLong);
    if (times.length === 0) return { bestDelta: 0, bestSim: 0 };
    const frames = await deps.frames.extractAt(longVideo, times, { size, signal });
    let bestDelta = 0;
    let bestSim = 0;
    for (const frame of frames) {
      const hash = computeFrameHash(frame);
      if (hash === 0n) continue;
      const sim = hashSimilarity(hash, anchor.hash);
      if (sim > bestSim) {
        bestSim = sim;
        bestDelta = frame.timeSec - anchor.timeSec;
      }
    }
    return { bestDelta, bestSim };
  };

  try {
    signal.throwIfAborted();
    let probe = await probeAnchor(ref1, candidateDeltas);
    let usedAnchor = ref1;

    if (probe.bestSim < ANCHOR_EARLY_STOP_SIM && ref2) {
      const second = await probeAnchor(ref2, candidateDeltas);
      if (second.bestSim > probe.bestSim) {
        probe = second;
        usedAnchor = ref2;
      }
    }
    if (probe.bestSim < ANCHOR_MIN_SIM) return null;

    let bestDelta = probe.bestDelta;
    if (diff > 1 && Math.abs(bestDelta) >= 0.1 && Math.abs(bestDelta - diff) >= 0.1) {
      const refineDeltas = [bestDelta - 0.5, bestDelta - 0.25, bestDelta + 0.25, bestDelta + 0.5];
      const refined = await probeAnchor(usedAnchor, refineDeltas);
      if (refined.bestSim > probe.bestSim) bestDelta = refined.bestDelta;
    }

    const overlapStart = Math.max(0, -bestDelta);
    const overlapEnd = Math.min(dShort, dLong - bestDelta);
    const overlapLen = overlapEnd - overlapStart;
    if (
      overlapLen < dShort * MIN_OVERLAP_RATIO ||
      dLong - overlapLen > MAX_TRIM_DIFF_SEC + 0.5 ||
      Math.abs(bestDelta) > MAX_TRIM_DIFF_SEC + 0.5
    ) {
      return null;
    }

    const innerAnchors = validAnchors.filter(
      (anchor) => anchor.timeSec >= overlapStart + EDGE_MARGIN_SEC && anchor.timeSec <= overlapEnd - EDGE_MARGIN_SEC,
    );
    const pool =
      innerAnchors.length > 0
        ? innerAnchors
        : validAnchors.filter((anchor) => anchor.timeSec >= overlapStart && anchor.timeSec <= overlapEnd);
    const verifyB = pickEvenly(pool, MAX_VERIFY_POINTS);
    if (verifyB.length === 0) return null;

    const targetTimes = verifyB.map((anchor) => anchor.timeSec + bestDelta);
    const extracted = await deps.frames.extractAt(longVideo, targetTimes, { size, signal });
    const matched = new Array<boolean>(verifyB.length).fill(false);

    let simSum = 0;
    let validPairs = 0;
    for (const frame of extracted) {
      let bestIdx = -1;
      let bestDiff = TIME_MATCH_EPS;
      for (let i = 0; i < targetTimes.length; i++) {
        if (matched[i]) continue;
        const d = Math.abs(frame.timeSec - targetTimes[i]!);
        if (d < bestDiff) {
          bestDiff = d;
          bestIdx = i;
        }
      }
      if (bestIdx < 0) continue;
      matched[bestIdx] = true;

      const hash = computeFrameHash(frame);
      if (hash === 0n) continue;
      const sim = hashSimilarity(hash, verifyB[bestIdx]!.hash);
      if (!Number.isNaN(sim)) {
        simSum += sim;
        validPairs++;
      }
    }

    const minValid = Math.min(4, verifyB.length);
    if (validPairs < minValid) return null;
    return simSum / validPairs;
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}

