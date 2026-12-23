import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Video } from '@tvm/shared';
import type { AppDeps, Frame } from '../../core/contracts.ts';
import { type QualityInfo, groupByRepresentative } from './grouping.ts';
import { verifyTrimmedPair } from './offset-verify.ts';
import { computeFrameHash } from './phash.ts';

const THRESHOLD = 0.9;

function group(videos: QualityInfo[], pairs: [number, number][]) {
  const edges = pairs.map(([videoA, videoB]) => ({ videoA, videoB, similarity: 1 }));
  const built = groupByRepresentative('similar', new Map(videos.map((v) => [v.id, v])), edges, THRESHOLD, new Set());
  return built.map(({ members }) => members.map(({ videoId }) => videoId));
}

const video = (id: number, durationSec: number, bitRate: number, height = 720): QualityInfo => ({
  id, durationSec, bitRate, height, width: 1280, sizeBytes: 1000,
});

test('앞을 자른 사본과 뒤를 자른 사본이 함께 있으면 둘 다 일치하는 원본을 대표로 묶는다', () => {
  const [original, head, tail] = [video(1, 600, 1000), video(2, 570, 1010), video(3, 590, 1005)];
  assert.deepEqual(group([original, head, tail], [[1, 2], [1, 3]]), [[1, 2, 3]]);
});

test('해상도가 낮거나 길이가 같은 영상은 많이 일치해도 대표를 대신하지 않는다', () => {
  assert.deepEqual(group([video(1, 600, 1000, 360), video(2, 570, 1010), video(3, 590, 1005)], [[1, 2], [1, 3]]), [[2, 1]]);
  assert.deepEqual(group([video(1, 600, 1000), video(2, 600.2, 1010), video(3, 600, 1005)], [[1, 2], [1, 3]]), [[2, 1]]);
});

/** seed마다 다른 무늬. mix가 크면 다른 무늬가 섞여 유사도가 떨어진다. */
function pattern(seed: number, mix = 0): Frame {
  const cell = (s: number, i: number) => {
    const x = Math.sin(s * 127.1 + i * 311.7) * 43758.5453;
    return x - Math.floor(x);
  };
  const data = Buffer.alloc(64 * 64 * 3);
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const i = (y >> 3) * 8 + (x >> 3);
      data.fill(Math.round(255 * ((1 - mix) * cell(seed, i) + mix * cell(seed + 5000, i))), (y * 64 + x) * 3, (y * 64 + x) * 3 + 3);
    }
  }
  return { timeSec: 0, width: 64, height: 64, data };
}

/** 앞 cutSec초를 자른 사본을 원본과 비교한다. 0.5초 어긋나면 기준에 조금 못 미치는 장면이 나온다. */
async function verifyCut(cutSec: number, hint: number | null) {
  const times = Array.from({ length: 30 }, (_, i) => 1 + i * 3);
  const hashes = times.map((_, i) => computeFrameHash(pattern(i)));
  const probes = new Set([5, 15, 25]);
  let extracted = 0;
  const deps = {
    settings: { get: () => ({ tileSize: 240, similarityThreshold: THRESHOLD }) },
    frames: {
      async extractAt(_: Video, wanted: number[]) {
        extracted += wanted.length;
        return wanted.map((timeSec) => {
          const index = times.findIndex((time) => Math.abs(time + cutSec - timeSec) < 0.6);
          if (index < 0) return { ...pattern(1000 + timeSec), timeSec };
          const exact = Math.abs(times[index]! + cutSec - timeSec) < 0.1;
          return { ...pattern(index, exact || probes.has(index) ? 0 : 0.3), timeSec };
        });
      },
    },
  } as unknown as AppDeps;
  const data = {
    timesSec: times,
    hi: Uint32Array.from(hashes, (hash) => Number(hash >> 32n)),
    lo: Uint32Array.from(hashes, (hash) => Number(hash & 0xffffffffn)),
  };
  const [long, short] = [{ durationSec: 105 }, { durationSec: 90 }] as Video[];
  const similarity = await verifyTrimmedPair(deps, long!, short!, data, data, hint, new AbortController().signal);
  return { similarity, extracted };
}

test('초 단위로 맞춘 위치가 기준에 못 미치면 더 촘촘히 맞춰 본다', async () => {
  assert.equal((await verifyCut(5.5, null)).similarity, 1);
});

test('예상 위치가 맞으면 나머지 위치의 장면은 뽑지 않는다', async () => {
  const { similarity, extracted } = await verifyCut(6, 6);
  assert.equal(similarity, 1);
  assert.ok(extracted <= 45, `뽑은 장면 ${extracted}개`);
});
