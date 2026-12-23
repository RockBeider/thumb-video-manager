import { HASH_BITS, hammingDistance63 } from './phash.ts';

export const SAMPLE_COUNT = 16;
const TRIM_MAX_DIFF_SEC = 60;
const LENGTH_MIN_RATIO = 0.9;
const SHIFT_MIN_DIFF_SEC = 0.5;
const STRONG_MATCH_DISTANCE = 16;
/** 장면 수가 40 이하이면 장면 간격이 넓어 실제 사본도 둘만 일치할 수 있다. 우연히 맞은 쌍은 재확인에서 걸러진다. */
const MIN_SHIFT_VOTES = 2;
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

    const shifted = Math.abs(dA - dB) > SHIFT_MIN_DIFF_SEC
      ? findShift(dataset, dA >= dB ? i : j, dA >= dB ? j : i)
      : null;
    if (directSim >= options.ambiguousLow || shifted) {
      ambiguous.push({
        videoA: idA, videoB: idB, directSim,
        shiftedSim: shifted?.similarity ?? 0, hintDelta: shifted?.delta ?? null,
      });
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

/** 강하게 일치한 장면들이 같은 시간 이동을 지지할 때만 실제 영상으로 재확인한다. */
function findShift(dataset: PackedDataset, long: number, short: number) {
  const { durations, frameOffsets, frameCounts, hi, lo, times } = dataset;
  const diff = durations[long]! - durations[short]!;
  const start = frameOffsets[long]!;
  const end = start + frameCounts[long]!;
  const count = frameCounts[short]!;
  // 장면이 많으면 먼저 균등 표본에서 일치 가능성을 확인한다.
  // 짧거나 단색 장면이 많은 영상은 유효한 장면을 놓치지 않도록 모두 확인한다.
  if (count > 2 * SAMPLE_COUNT && dataset.validCounts[short]! === count) {
    let left = start;
    let found = false;
    for (let k = 0; k < SAMPLE_COUNT && !found; k++) {
      const a = frameOffsets[short]! + Math.floor((k + 0.5) * count / SAMPLE_COUNT);
      const t = times[a]!;
      while (left < end && times[left]! < t - 1) left++;
      for (let b = left; b < end && times[b]! <= t + diff + 1; b++) {
        if (hammingDistance63(hi[a]!, lo[a]!, hi[b]!, lo[b]!) <= STRONG_MATCH_DISTANCE) {
          found = true;
          break;
        }
      }
    }
    if (!found) return null;
  }
  // 정수 초 경계 양쪽의 일치를 모으되 한 장면은 같은 후보에 한 번만 반영한다.
  let votes: Map<number, { lastShort: number; lastLong: number; count: number; sum: number }> | undefined;
  let left = start;
  for (let k = 0; k < count; k++) {
    const a = frameOffsets[short]! + k;
    const h = hi[a]!;
    const l = lo[a]!;
    if (!h && !l) continue;
    const t = times[a]!;
    while (left < end && times[left]! < t - 1) left++;
    for (let b = left; b < end && times[b]! <= t + diff + 1; b++) {
      const distance = hammingDistance63(h, l, hi[b]!, lo[b]!);
      if (distance > STRONG_MATCH_DISTANCE || (!hi[b] && !lo[b])) continue;
      const offset = times[b]! - t;
      votes ??= new Map();
      for (let d = Math.floor(offset); d <= Math.ceil(offset); d++) {
        const delta = Math.max(0, Math.min(diff, d));
        const vote = votes.get(delta);
        if (!vote) votes.set(delta, { lastShort: k, lastLong: b, count: 1, sum: distance });
        else if (vote.lastShort !== k && vote.lastLong < b) {
          vote.lastShort = k;
          vote.lastLong = b;
          vote.count++;
          vote.sum += distance;
        }
      }
    }
  }
  if (!votes) return null;
  // 비교할 장면이 늘수록 우연히 같은 이동량에 모이는 해시도 늘어난다.
  const validCount = Math.min(dataset.validCounts[short]!, dataset.validCounts[long]!);
  const required = Math.max(MIN_SHIFT_VOTES, Math.ceil(validCount * 0.05));
  let best = null;
  for (const [delta, vote] of votes) {
    if (vote.count < required) continue;
    const similarity = 1 - vote.sum / (vote.count * HASH_BITS);
    if (!best || vote.count > best.count || (vote.count === best.count && similarity > best.similarity)) {
      best = { delta, count: vote.count, similarity };
    }
  }
  return best;
}
