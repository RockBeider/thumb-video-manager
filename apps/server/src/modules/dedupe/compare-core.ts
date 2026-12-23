import { HASH_BITS, hammingDistance63 } from './phash.ts';

export const SAMPLE_COUNT = 16;
const TRIM_MAX_DIFF_SEC = 60;
const LENGTH_MIN_RATIO = 0.9;
const SHIFT_MIN_DIFF_SEC = 0.5;
const SHIFT_EXTRA_OFFSETS_DIFF_SEC = 4;
const FAST_PATH_MIN_SIM = 0.62;

export interface SimilarVideoInput {
  id: number;
  durationSec: number | null;
  timesSec: number[];
  hi: Uint32Array;
  lo: Uint32Array;
}

export interface PackedDatasetBuffers {
  count: number;
  videoIds: SharedArrayBuffer;
  durations: SharedArrayBuffer;
  frameOffsets: SharedArrayBuffer;
  frameCounts: SharedArrayBuffer;
  validCounts: SharedArrayBuffer;
  hi: SharedArrayBuffer;
  lo: SharedArrayBuffer;
  times: SharedArrayBuffer;
  sampleHi: SharedArrayBuffer;
  sampleLo: SharedArrayBuffer;
  sampleValidCount: SharedArrayBuffer;
}

export interface PackedDataset {
  count: number;
  videoIds: Int32Array;
  durations: Float64Array;
  frameOffsets: Int32Array;
  frameCounts: Int32Array;
  validCounts: Int32Array;
  hi: Uint32Array;
  lo: Uint32Array;
  times: Float32Array;
  sampleHi: Uint32Array;
  sampleLo: Uint32Array;
  sampleValidCount: Uint8Array;
}

export interface ConfirmedPair {
  videoA: number;
  videoB: number;
  similarity: number;
}

export interface AmbiguousPair {
  videoA: number;
  videoB: number;
  directSim: number;
  shiftedSim: number;
  hintDelta: number | null;
}

export interface CompareOptions {
  threshold: number;
  ambiguousLow: number;
}

/** 영상들의 장면 해시와 시각을 SharedArrayBuffer 기반 연속 배열로 묶는다. */
export function packDataset(videos: readonly SimilarVideoInput[]): {
  dataset: PackedDataset;
  buffers: PackedDatasetBuffers;
} {
  const count = videos.length;
  let totalFrames = 0;
  for (const video of videos) {
    totalFrames += Math.min(video.hi.length, video.lo.length);
  }

  const buffers: PackedDatasetBuffers = {
    count,
    videoIds: new SharedArrayBuffer(count * 4),
    durations: new SharedArrayBuffer(count * 8),
    frameOffsets: new SharedArrayBuffer(count * 4),
    frameCounts: new SharedArrayBuffer(count * 4),
    validCounts: new SharedArrayBuffer(count * 4),
    hi: new SharedArrayBuffer(totalFrames * 4),
    lo: new SharedArrayBuffer(totalFrames * 4),
    times: new SharedArrayBuffer(totalFrames * 4),
    sampleHi: new SharedArrayBuffer(count * SAMPLE_COUNT * 4),
    sampleLo: new SharedArrayBuffer(count * SAMPLE_COUNT * 4),
    sampleValidCount: new SharedArrayBuffer(count),
  };

  const dataset = unpackDataset(buffers);
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    const video = videos[i]!;
    const frameCount = Math.min(video.hi.length, video.lo.length);
    dataset.videoIds[i] = video.id;
    dataset.durations[i] = video.durationSec ?? 0;
    dataset.frameOffsets[i] = cursor;
    dataset.frameCounts[i] = frameCount;

    let valid = 0;
    for (let k = 0; k < frameCount; k++) {
      const h = video.hi[k]!;
      const l = video.lo[k]!;
      dataset.hi[cursor + k] = h;
      dataset.lo[cursor + k] = l;
      dataset.times[cursor + k] = video.timesSec[k] ?? 0;
      if (h !== 0 || l !== 0) valid++;
    }
    dataset.validCounts[i] = valid;

    if (frameCount >= SAMPLE_COUNT) {
      const sampleBase = i * SAMPLE_COUNT;
      let sampleValid = 0;
      for (let k = 0; k < SAMPLE_COUNT; k++) {
        const idx = Math.floor(((k + 0.5) * frameCount) / SAMPLE_COUNT);
        const h = video.hi[idx]!;
        const l = video.lo[idx]!;
        dataset.sampleHi[sampleBase + k] = h;
        dataset.sampleLo[sampleBase + k] = l;
        if (h !== 0 || l !== 0) sampleValid++;
      }
      dataset.sampleValidCount[i] = sampleValid;
    }
    cursor += frameCount;
  }

  return { dataset, buffers };
}

export function unpackDataset(buffers: PackedDatasetBuffers): PackedDataset {
  return {
    count: buffers.count,
    videoIds: new Int32Array(buffers.videoIds),
    durations: new Float64Array(buffers.durations),
    frameOffsets: new Int32Array(buffers.frameOffsets),
    frameCounts: new Int32Array(buffers.frameCounts),
    validCounts: new Int32Array(buffers.validCounts),
    hi: new Uint32Array(buffers.hi),
    lo: new Uint32Array(buffers.lo),
    times: new Float32Array(buffers.times),
    sampleHi: new Uint32Array(buffers.sampleHi),
    sampleLo: new Uint32Array(buffers.sampleLo),
    sampleValidCount: new Uint8Array(buffers.sampleValidCount),
  };
}

/** 기준 영상 i와 뒤따르는 모든 영상 j(i < j)를 비교해 확정/애매 쌍을 수집한다. */
export function compareRow(
  dataset: PackedDataset,
  i: number,
  options: CompareOptions,
  confirmed: ConfirmedPair[],
  ambiguous: AmbiguousPair[],
): void {
  const { count, videoIds, durations, validCounts } = dataset;
  const validA = validCounts[i]!;
  if (validA === 0) return;

  const idA = videoIds[i]!;
  const dA = durations[i]!;

  for (let j = i + 1; j < count; j++) {
    const validB = validCounts[j]!;
    if (validB === 0) continue;

    const dB = durations[j]!;
    let canTrimVerify = false;
    if (dA > 0 && dB > 0) {
      const diff = Math.abs(dA - dB);
      const maxD = dA > dB ? dA : dB;
      const minD = dA > dB ? dB : dA;
      if (diff > TRIM_MAX_DIFF_SEC && minD / maxD < LENGTH_MIN_RATIO) continue;
      canTrimVerify = diff <= TRIM_MAX_DIFF_SEC;
    }

    const minDirectSim = canTrimVerify ? options.ambiguousLow : options.threshold;
    const directSim = computeDirectSimilarity(dataset, i, j, minDirectSim);
    const idB = videoIds[j]!;

    if (directSim >= options.threshold) {
      confirmed.push({ videoA: idA, videoB: idB, similarity: directSim });
      continue;
    }

    if (!canTrimVerify) continue;

    let shiftedSim = 0;
    let hintDelta: number | null = null;
    if (Math.abs(dA - dB) > SHIFT_MIN_DIFF_SEC) {
      const shifted = computeBestShiftedSimilarity(dataset, i, j, options.ambiguousLow);
      shiftedSim = shifted.similarity;
      hintDelta = shifted.delta;
    }

    if (Math.max(directSim, shiftedSim) >= options.ambiguousLow) {
      ambiguous.push({ videoA: idA, videoB: idB, directSim, shiftedSim, hintDelta });
    }
  }
}

function computeDirectSimilarity(dataset: PackedDataset, i: number, j: number, minSim: number): number {
  const { frameOffsets, frameCounts, validCounts, hi, lo, sampleHi, sampleLo, sampleValidCount } = dataset;
  const nA = frameCounts[i]!;
  const nB = frameCounts[j]!;
  const offA = frameOffsets[i]!;
  const offB = frameOffsets[j]!;
  const validA = validCounts[i]!;
  const validB = validCounts[j]!;

  // 두 영상의 프레임 수와 유효 샘플 16개가 모두 같으면 연속 패킹 배열로 빠르게 탈락시킨다.
  if (
    nA === nB &&
    nA >= SAMPLE_COUNT &&
    sampleValidCount[i] === SAMPLE_COUNT &&
    sampleValidCount[j] === SAMPLE_COUNT &&
    minSim > FAST_PATH_MIN_SIM
  ) {
    const baseA = i * SAMPLE_COUNT;
    const baseB = j * SAMPLE_COUNT;
    const sampleThreshold = 0.5 + (minSim - 0.5) * 0.48;
    const sampleCutoff = Math.floor(SAMPLE_COUNT * HASH_BITS * (1 - sampleThreshold));
    let sampleDist = 0;
    for (let k = 0; k < SAMPLE_COUNT; k++) {
      sampleDist += hammingDistance63(
        sampleHi[baseA + k]!,
        sampleLo[baseA + k]!,
        sampleHi[baseB + k]!,
        sampleLo[baseB + k]!,
      );
    }
    if (sampleDist > sampleCutoff) return 0;
  }

  const maxAllowedFrac = 1 - minSim;
  const minValidPairs = Math.min(Math.min(validA, validB), 3);
  if (minValidPairs === 0) return 0;

  let dist = 0;
  let validPairs = 0;

  if (nA === nB) {
    const maxRemainingPossible = Math.min(validA, validB);
    for (let k = 0; k < nA; k++) {
      const hA = hi[offA + k]!;
      const lA = lo[offA + k]!;
      const hB = hi[offB + k]!;
      const lB = lo[offB + k]!;
      if ((hA === 0 && lA === 0) || (hB === 0 && lB === 0)) continue;
      dist += hammingDistance63(hA, lA, hB, lB);
      validPairs++;
      const upperTotalPairs = Math.min(maxRemainingPossible, validPairs + (nA - k - 1));
      if (dist > upperTotalPairs * HASH_BITS * maxAllowedFrac) return 0;
    }
  } else {
    const shortOff = nA < nB ? offA : offB;
    const shortCount = nA < nB ? nA : nB;
    const longOff = nA < nB ? offB : offA;
    const longCount = nA < nB ? nB : nA;
    const maxRemainingPossible = Math.min(validA, validB);
    for (let k = 0; k < shortCount; k++) {
      const hS = hi[shortOff + k]!;
      const lS = lo[shortOff + k]!;
      if (hS === 0 && lS === 0) continue;
      const longIdx = Math.floor(((k + 0.5) * longCount) / shortCount);
      const hL = hi[longOff + longIdx]!;
      const lL = lo[longOff + longIdx]!;
      if (hL === 0 && lL === 0) continue;
      dist += hammingDistance63(hS, lS, hL, lL);
      validPairs++;
      const upperTotalPairs = Math.min(maxRemainingPossible, validPairs + (shortCount - k - 1));
      if (dist > upperTotalPairs * HASH_BITS * maxAllowedFrac) return 0;
    }
  }

  if (validPairs < minValidPairs) return 0;
  return 1 - dist / (validPairs * HASH_BITS);
}

function computeBestShiftedSimilarity(
  dataset: PackedDataset,
  i: number,
  j: number,
  minSim: number,
): { similarity: number; delta: number | null } {
  const { durations, frameOffsets, frameCounts, hi, lo, times } = dataset;
  const dA = durations[i]!;
  const dB = durations[j]!;
  const longIdx = dA >= dB ? i : j;
  const shortIdx = dA >= dB ? j : i;
  const dLong = durations[longIdx]!;
  const dShort = durations[shortIdx]!;
  const diff = dLong - dShort;
  if (diff <= 0) return { similarity: 0, delta: null };

  const offsets = diff >= SHIFT_EXTRA_OFFSETS_DIFF_SEC
    ? [diff, 0, diff * 0.5, diff * 0.25, diff * 0.75]
    : [diff, 0];

  const offS = frameOffsets[shortIdx]!;
  const nS = frameCounts[shortIdx]!;
  const offL = frameOffsets[longIdx]!;
  const nL = frameCounts[longIdx]!;
  if (nS === 0 || nL === 0) return { similarity: 0, delta: null };

  const timeTol = Math.max(1.5, (dLong / nL) * 0.8);
  const maxAllowedFrac = 1 - minSim;
  const minValidPairs = Math.min(nS, 3);
  let bestSim = 0;
  let bestDelta: number | null = null;

  for (const delta of offsets) {
    // 16개 균등 위치로 먼저 거친 필터링을 수행한다.
    if (nS >= SAMPLE_COUNT && minSim > FAST_PATH_MIN_SIM) {
      let sampleDist = 0;
      let samplePairs = 0;
      for (let s = 0; s < SAMPLE_COUNT; s++) {
        const k = Math.floor(((s + 0.5) * nS) / SAMPLE_COUNT);
        const hS = hi[offS + k]!;
        const lS = lo[offS + k]!;
        if (hS === 0 && lS === 0) continue;
        const target = times[offS + k]! + delta;
        const match = findNearestFrame(times, offL, nL, dLong, target, timeTol);
        if (match < 0) continue;
        const hL = hi[offL + match]!;
        const lL = lo[offL + match]!;
        if (hL === 0 && lL === 0) continue;
        sampleDist += hammingDistance63(hS, lS, hL, lL);
        samplePairs++;
      }
      if (samplePairs >= 4) {
        const sampleSim = 1 - sampleDist / (samplePairs * HASH_BITS);
        if (sampleSim < minSim - 0.15) continue;
      }
    }

    let dist = 0;
    let validPairs = 0;
    for (let k = 0; k < nS; k++) {
      const hS = hi[offS + k]!;
      const lS = lo[offS + k]!;
      if (hS === 0 && lS === 0) continue;
      const target = times[offS + k]! + delta;
      const match = findNearestFrame(times, offL, nL, dLong, target, timeTol);
      if (match < 0) continue;
      const hL = hi[offL + match]!;
      const lL = lo[offL + match]!;
      if (hL === 0 && lL === 0) continue;
      dist += hammingDistance63(hS, lS, hL, lL);
      validPairs++;
      if (validPairs >= 8 && dist > (validPairs + (nS - k - 1)) * HASH_BITS * maxAllowedFrac) {
        validPairs = -1;
        break;
      }
    }
    if (validPairs < minValidPairs) continue;
    const sim = 1 - dist / (validPairs * HASH_BITS);
    if (sim > bestSim) {
      bestSim = sim;
      bestDelta = delta;
    }
  }

  return { similarity: bestSim, delta: bestDelta };
}

function findNearestFrame(
  times: Float32Array,
  offset: number,
  count: number,
  duration: number,
  targetSec: number,
  toleranceSec: number,
): number {
  if (count <= 0 || targetSec < -toleranceSec || targetSec > duration + toleranceSec) return -1;
  let guess = Math.round((targetSec / duration) * count - 0.5);
  if (guess < 0) guess = 0;
  else if (guess >= count) guess = count - 1;

  // 균등 간격 가정이 약간 어긋난 경우 좌우 이웃까지 확인한다.
  while (guess > 0 && times[offset + guess - 1]! >= targetSec) guess--;
  while (guess + 1 < count && times[offset + guess + 1]! <= targetSec) guess++;

  let bestIdx = guess;
  let bestDiff = Math.abs(times[offset + guess]! - targetSec);
  if (guess > 0) {
    const d = Math.abs(times[offset + guess - 1]! - targetSec);
    if (d < bestDiff) {
      bestDiff = d;
      bestIdx = guess - 1;
    }
  }
  if (guess + 1 < count) {
    const d = Math.abs(times[offset + guess + 1]! - targetSec);
    if (d < bestDiff) {
      bestDiff = d;
      bestIdx = guess + 1;
    }
  }
  return bestDiff <= toleranceSec ? bestIdx : -1;
}

