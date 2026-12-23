import assert from 'node:assert/strict';
import { createHash, randomFillSync } from 'node:crypto';
import { copyFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { API, type DuplicateListResult, type Job, type Video } from '@tvm/shared';
import type { Ffmpeg, Frame, FrameExtractor } from '../../core/contracts.ts';
import { transaction } from '../../core/db.ts';
import { createTestApp } from '../../core/testing.ts';
import { compareSimilarVideos } from './compare.ts';
import { runDedupe } from './service.ts';
import { HASH_ALGO, computeFrameHash, decodeHashesToU32, encodeHashes, hashSimilarity } from './phash.ts';

function ensureFolder(db: import('node:sqlite').DatabaseSync, path = 'X:\\videos'): number {
  const existing = db.prepare('SELECT id FROM folders WHERE path = ?').get(path) as { id: number } | undefined;
  if (existing) return existing.id;
  const { lastInsertRowid } = db.prepare('INSERT INTO folders (path, added_at) VALUES (?, ?)').run(path, Date.now());
  return Number(lastInsertRowid);
}

function insertVideo(
  db: import('node:sqlite').DatabaseSync,
  input: {
    folderId: number;
    path: string;
    sizeBytes?: number;
    mtimeMs?: number;
    quickHash?: string | null;
    durationSec?: number | null;
    width?: number | null;
    height?: number | null;
    bitRate?: number | null;
    status?: 'ok' | 'error' | 'missing';
  },
): Video {
  const fileName = basename(input.path);
  const sizeBytes = input.sizeBytes ?? 1000;
  const mtimeMs = input.mtimeMs ?? 1000;
  const quickHash = input.quickHash ?? null;
  const durationSec = input.durationSec ?? 10;
  const width = input.width ?? 1280;
  const height = input.height ?? 720;
  const bitRate = input.bitRate ?? 1000;
  const status = input.status ?? 'ok';
  const addedAt = Date.now();
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO videos (
        folder_id, path, file_name, size_bytes, mtime_ms, quick_hash,
        duration_sec, width, height, fps, video_codec, audio_codec, bit_rate,
        status, error, added_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 30, 'h264', 'aac', ?, ?, NULL, ?)`,
    )
    .run(input.folderId, input.path, fileName, sizeBytes, mtimeMs, quickHash, durationSec, width, height, bitRate, status, addedAt);
  return {
    id: Number(lastInsertRowid),
    folderId: input.folderId,
    path: input.path,
    fileName,
    sizeBytes,
    mtimeMs,
    quickHash,
    durationSec,
    width,
    height,
    fps: 30,
    videoCodec: 'h264',
    audioCodec: 'aac',
    bitRate,
    status,
    error: null,
    addedAt,
  };
}

function quickFileTag(filePath: string): string {
  const hash = createHash('sha256').update(String(statSync(filePath).size)).digest('hex');
  return hash.slice(0, 32);
}

function saveRawHashes(
  db: import('node:sqlite').DatabaseSync,
  video: Video,
  timesSec: number[],
  hashes: bigint[],
  algo = HASH_ALGO,
  sourceSize = video.sizeBytes,
  sourceMtimeMs = video.mtimeMs,
): void {
  db.prepare(
    `INSERT INTO frame_hashes (video_id, algo, times_sec, hashes, source_size, source_mtime_ms)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (video_id) DO UPDATE SET
       algo = excluded.algo,
       times_sec = excluded.times_sec,
       hashes = excluded.hashes,
       source_size = excluded.source_size,
       source_mtime_ms = excluded.source_mtime_ms`,
  ).run(video.id, algo, JSON.stringify(timesSec), encodeHashes(hashes), sourceSize, sourceMtimeMs);
}

function makePatternFrame(timeSec: number, width: number, height: number, seed: number): Frame {
  const data = Buffer.allocUnsafe(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      const nx = x / width;
      const ny = y / height;
      const v1 = Math.sin((nx * 6 + seed * 0.7) * Math.PI) * Math.cos((ny * 5 + seed * 1.1) * Math.PI);
      const v2 = Math.sin(((nx + ny) * 4 + seed * 1.9) * Math.PI);
      const lum = Math.max(0, Math.min(255, Math.round(128 + 75 * v1 + 45 * v2)));
      data[idx] = lum;
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(lum * 0.9 + 12 * Math.sin(seed + nx * 3))));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(lum * 0.8 + 20 * Math.cos(seed + ny * 3))));
    }
  }
  return { timeSec, width, height, data };
}

function makeNoisyBlackFrame(timeSec: number, width: number, height: number, noise = 2): Frame {
  const data = Buffer.allocUnsafe(width * height * 3);
  let state = Math.floor(timeSec * 1000) + 17;
  for (let i = 0; i < data.length; i++) {
    state = (state * 1664525 + 1013904223) >>> 0;
    data[i] = state % (noise + 1);
  }
  return { timeSec, width, height, data };
}

async function extractRgbFrames(
  ffmpeg: Ffmpeg,
  filePath: string,
  timesSec: readonly number[],
  width = 64,
  height = 36,
  signal?: AbortSignal,
): Promise<Frame[]> {
  const expected = width * height * 3;
  const frames: Frame[] = [];
  for (const timeSec of timesSec) {
    const { stdout } = await ffmpeg.run(
      'ffmpeg',
      [
        '-v',
        'error',
        '-ss',
        timeSec.toFixed(3),
        '-i',
        filePath,
        '-frames:v',
        '1',
        '-vf',
        `scale=${width}:${height}`,
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        'pipe:1',
      ],
      { signal },
    );
    if (stdout.length >= expected) {
      frames.push({ timeSec, width, height, data: stdout.subarray(0, expected) });
    }
  }
  return frames;
}

function evenTimes(durationSec: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => ((i + 0.5) * durationSec) / count);
}

function makeValidHash(baseBits: bigint, flipPositions: readonly number[]): bigint {
  let h = (1n << 63n) | (baseBits & ((1n << 63n) - 1n));
  for (const pos of flipPositions) {
    h ^= 1n << BigInt(pos);
  }
  return h;
}

async function runDedupeAndWait(app: import('fastify').FastifyInstance, deps: import('../../core/contracts.ts').AppDeps): Promise<Job> {
  const response = await app.inject({ method: 'POST', url: API.dedupe });
  assert.equal(response.statusCode, 200, response.body);
  const queued = response.json<Job>();
  await deps.jobs.idle();
  return deps.jobs.list().find((job) => job.id === queued.id)!;
}

async function getDuplicates(app: import('fastify').FastifyInstance, query = ''): Promise<DuplicateListResult> {
  const response = await app.inject({ url: query ? `${API.duplicates}?${query}` : API.duplicates });
  assert.equal(response.statusCode, 200, response.body);
  return response.json<DuplicateListResult>();
}

test('지각 해시: 인코딩 왕복, 단색 0n 마킹, 해상도 불변성, 서로 다른 패턴 구분', () => {
  const solid = makeNoisyBlackFrame(1, 64, 36, 2);
  assert.equal(computeFrameHash(solid), 0n);

  const whiteData = Buffer.alloc(64 * 36 * 3, 240);
  assert.equal(computeFrameHash({ timeSec: 1, width: 64, height: 36, data: whiteData }), 0n);

  const hiRes = makePatternFrame(1, 160, 90, 1.3);
  const loRes = makePatternFrame(1, 80, 45, 1.3);
  const hHi = computeFrameHash(hiRes);
  const hLo = computeFrameHash(loRes);
  assert.notEqual(hHi, 0n);
  assert.notEqual(hLo, 0n);
  assert.ok(hashSimilarity(hHi, hLo) > 0.95, `동일 패턴 유사도 낮음: ${hashSimilarity(hHi, hLo)}`);

  const other = makePatternFrame(1, 160, 90, 9.7);
  const hOther = computeFrameHash(other);
  const diffSim = hashSimilarity(hHi, hOther);
  assert.ok(diffSim < 0.75, `다른 패턴 유사도 높음: ${diffSim}`);

  const encoded = encodeHashes([0n, hHi, hOther]);
  const decoded = decodeHashesToU32(encoded);
  assert.equal(decoded.hi[0], 0);
  assert.equal(decoded.lo[0], 0);
  assert.equal((BigInt(decoded.hi[1]!) << 32n) | BigInt(decoded.lo[1]!), hHi);
  assert.equal((BigInt(decoded.hi[2]!) << 32n) | BigInt(decoded.lo[2]!), hOther);
});

test('완전히 같은 파일은 exact 묶음으로 탐지되고 content_hashes 캐시를 재사용한다', async (t) => {
  const { app, deps, makeVideo, videosDir } = await createTestApp(t);
  const orig = makeVideo('orig.mp4', { seconds: 2 });
  const copy = join(videosDir, 'copy.mp4');
  copyFileSync(orig, copy);
  const st1 = statSync(orig);
  const st2 = statSync(copy);
  const qh = quickFileTag(orig);
  const folderId = ensureFolder(deps.db, videosDir);

  const v1 = insertVideo(deps.db, { folderId, path: orig, sizeBytes: st1.size, mtimeMs: st1.mtimeMs, quickHash: qh, durationSec: 2, width: 320, height: 180, bitRate: 500 });
  const v2 = insertVideo(deps.db, { folderId, path: copy, sizeBytes: st2.size, mtimeMs: st2.mtimeMs, quickHash: qh, durationSec: 2, width: 320, height: 180, bitRate: 500 });

  // 동일한 장면 해시를 저장해도 exact 묶음의 복제본이 similar에 중복 노출되지 않아야 한다.
  const times = evenTimes(2, 10);
  const hashes = times.map((_, i) => makeValidHash(0x123456789abcdef0n + BigInt(i), []));
  saveRawHashes(deps.db, v1, times, hashes);
  saveRawHashes(deps.db, v2, times, hashes);

  const job = await runDedupeAndWait(app, deps);
  assert.equal(job.status, 'done');

  const result = await getDuplicates(app);
  assert.equal(result.total, 1);
  assert.equal(result.groups[0]!.kind, 'exact');
  assert.equal(result.groups[0]!.members.length, 2);
  assert.equal(result.groups[0]!.reclaimableBytes, st2.size);

  const cachedCount = deps.db.prepare('SELECT COUNT(*) AS n FROM content_hashes').get() as { n: number };
  assert.equal(cachedCount.n, 2);

  // 캐시 값을 서로 다르게 바꾸고 source_size/source_mtime_ms를 유지하면 디스크 재계산 없이 캐시를 쓴다.
  deps.db.prepare("UPDATE content_hashes SET sha256 = 'cached-a' WHERE video_id = ?").run(v1.id);
  deps.db.prepare("UPDATE content_hashes SET sha256 = 'cached-b' WHERE video_id = ?").run(v2.id);
  await runDedupeAndWait(app, deps);
  const afterCache = await getDuplicates(app, 'kind=exact');
  assert.equal(afterCache.total, 0);
});

test('해상도와 코덱이 다른 재인코딩 영상을 similar로 묶고 고해상도를 대표로 선정한다', async (t) => {
  const { app, deps, makeVideo, videosDir } = await createTestApp(t);
  const hiFile = makeVideo('high.mp4', { source: 'testsrc2', seconds: 4, size: '320x180' });
  const loFile = join(videosDir, 'low.mkv');
  await deps.ffmpeg.run('ffmpeg', ['-v', 'error', '-y', '-i', hiFile, '-vf', 'scale=160:90', '-c:v', 'mpeg4', '-b:v', '200k', loFile]);

  const folderId = ensureFolder(deps.db, videosDir);
  const stHi = statSync(hiFile);
  const stLo = statSync(loFile);
  const vHi = insertVideo(deps.db, { folderId, path: hiFile, sizeBytes: stHi.size, mtimeMs: stHi.mtimeMs, durationSec: 4, width: 320, height: 180, bitRate: 600 });
  const vLo = insertVideo(deps.db, { folderId, path: loFile, sizeBytes: stLo.size, mtimeMs: stLo.mtimeMs, durationSec: 4, width: 160, height: 90, bitRate: 200 });

  const times = evenTimes(4, 20);
  deps.hasher.saveFrameHashes(vHi, await extractRgbFrames(deps.ffmpeg, hiFile, times));
  deps.hasher.saveFrameHashes(vLo, await extractRgbFrames(deps.ffmpeg, loFile, times));

  const job = await runDedupeAndWait(app, deps);
  assert.equal(job.status, 'done');

  const result = await getDuplicates(app);
  assert.equal(result.total, 1);
  const group = result.groups[0]!;
  assert.equal(group.kind, 'similar');
  assert.equal(group.members[0]!.video.id, vHi.id);
  assert.equal(group.members[0]!.isRepresentative, true);
  assert.equal(group.members[0]!.similarity, 1);
  assert.equal(group.members[1]!.video.id, vLo.id);
  assert.ok(group.members[1]!.similarity >= 0.9);
});

test('앞 5초가 잘린 영상은 extractAt 시간차 재확인으로 similar로 탐지한다', async (t) => {
  let extractCalls = 0;
  let realFfmpeg: Ffmpeg | null = null;
  const spyExtractor: FrameExtractor = {
    async extractAt(video, timesSec, options) {
      extractCalls++;
      return extractRgbFrames(realFfmpeg!, video.path, timesSec, 64, 36, options.signal);
    },
  };

  const { app, deps, makeVideo, videosDir } = await createTestApp(t, { overrides: { frames: spyExtractor } });
  realFfmpeg = deps.ffmpeg;

  const longFile = makeVideo('long.mp4', { source: 'testsrc2', seconds: 15, size: '320x180' });
  const shortFile = join(videosDir, 'trimmed.mp4');
  await deps.ffmpeg.run('ffmpeg', ['-v', 'error', '-y', '-ss', '5', '-i', longFile, '-c:v', 'mpeg4', '-q:v', '5', shortFile]);

  const folderId = ensureFolder(deps.db, videosDir);
  const stLong = statSync(longFile);
  const stShort = statSync(shortFile);
  const vLong = insertVideo(deps.db, { folderId, path: longFile, sizeBytes: stLong.size, mtimeMs: stLong.mtimeMs, durationSec: 15, width: 320, height: 180, bitRate: 600 });
  const vShort = insertVideo(deps.db, { folderId, path: shortFile, sizeBytes: stShort.size, mtimeMs: stShort.mtimeMs, durationSec: 10, width: 320, height: 180, bitRate: 500 });

  deps.hasher.saveFrameHashes(vLong, await extractRgbFrames(deps.ffmpeg, longFile, evenTimes(15, 20)));
  deps.hasher.saveFrameHashes(vShort, await extractRgbFrames(deps.ffmpeg, shortFile, evenTimes(10, 20)));

  const job = await runDedupeAndWait(app, deps);
  assert.equal(job.status, 'done');
  assert.ok(extractCalls >= 1, '시간차 재확인 시 extractAt이 호출되어야 한다');

  const result = await getDuplicates(app);
  assert.equal(result.total, 1);
  assert.equal(result.groups[0]!.kind, 'similar');
  assert.equal(result.groups[0]!.members.length, 2);
});

test('길이만 같은 다른 영상은 중복으로 묶지 않는다', async (t) => {
  const { app, deps, makeVideo, videosDir } = await createTestApp(t);
  const fileA = makeVideo('a.mp4', { source: 'testsrc2', seconds: 4, size: '320x180' });
  const fileB = makeVideo('b.mp4', { source: 'smptebars', seconds: 4, size: '320x180' });
  const folderId = ensureFolder(deps.db, videosDir);
  const stA = statSync(fileA);
  const stB = statSync(fileB);
  const vA = insertVideo(deps.db, { folderId, path: fileA, sizeBytes: stA.size, mtimeMs: stA.mtimeMs, durationSec: 4, width: 320, height: 180 });
  const vB = insertVideo(deps.db, { folderId, path: fileB, sizeBytes: stB.size, mtimeMs: stB.mtimeMs, durationSec: 4, width: 320, height: 180 });

  const times = evenTimes(4, 20);
  deps.hasher.saveFrameHashes(vA, await extractRgbFrames(deps.ffmpeg, fileA, times));
  deps.hasher.saveFrameHashes(vB, await extractRgbFrames(deps.ffmpeg, fileB, times));

  await runDedupeAndWait(app, deps);
  assert.equal((await getDuplicates(app)).total, 0);
});

test('검은 화면이 많은 영상에서 단색을 제외해 오탐을 막고 유효 장면이 같으면 탐지한다', async (t) => {
  const { app, deps } = await createTestApp(t);
  const folderId = ensureFolder(deps.db);
  const times = evenTimes(10, 10);

  const blackA = insertVideo(deps.db, { folderId, path: 'X:\\v\\black-a.mp4' });
  const blackB = insertVideo(deps.db, { folderId, path: 'X:\\v\\black-b.mp4' });
  deps.hasher.saveFrameHashes(blackA, times.map((sec) => makeNoisyBlackFrame(sec, 64, 36, 2)));
  deps.hasher.saveFrameHashes(blackB, times.map((sec) => makeNoisyBlackFrame(sec + 5, 64, 36, 2)));
  await runDedupeAndWait(app, deps);
  assert.equal((await getDuplicates(app)).total, 0);

  // 80% 검은 화면 + 20% 서로 다른 패턴 -> 오탐 없음
  const diffA = times.map((sec, i) => (i < 8 ? makeNoisyBlackFrame(sec, 64, 36, 2) : makePatternFrame(sec, 64, 36, i + 1)));
  const diffB = times.map((sec, i) => (i < 8 ? makeNoisyBlackFrame(sec, 64, 36, 2) : makePatternFrame(sec, 64, 36, i + 20)));
  deps.hasher.saveFrameHashes(blackA, diffA);
  deps.hasher.saveFrameHashes(blackB, diffB);
  await runDedupeAndWait(app, deps);
  assert.equal((await getDuplicates(app)).total, 0);

  // 80% 검은 화면 + 20% 같은 패턴 -> 정상 탐지
  const sameB = times.map((sec, i) => (i < 8 ? makeNoisyBlackFrame(sec, 64, 36, 2) : makePatternFrame(sec, 64, 36, i + 1)));
  deps.hasher.saveFrameHashes(blackB, sameB);
  await runDedupeAndWait(app, deps);
  assert.equal((await getDuplicates(app)).total, 1);
});

test('연쇄 묶임 방지: A-B와 B-C가 유사해도 A-C가 기준 미만이면 C는 묶지 않는다', async (t) => {
  const { app, deps } = await createTestApp(t);
  const folderId = ensureFolder(deps.db);
  const times = evenTimes(10, 10);

  const vA = insertVideo(deps.db, { folderId, path: 'X:\\v\\A.mp4', width: 1920, height: 1080, bitRate: 5000, sizeBytes: 5000 });
  const vB = insertVideo(deps.db, { folderId, path: 'X:\\v\\B.mp4', width: 1280, height: 720, bitRate: 3000, sizeBytes: 3000 });
  const vC = insertVideo(deps.db, { folderId, path: 'X:\\v\\C.mp4', width: 640, height: 360, bitRate: 1000, sizeBytes: 1000 });

  const base = 0x5555555555555555n;
  // A-B 5비트 차(유사도 ~0.92), B-C 다른 5비트 차(유사도 ~0.92), A-C 10비트 차(유사도 ~0.84)
  saveRawHashes(deps.db, vA, times, times.map(() => makeValidHash(base, [])));
  saveRawHashes(deps.db, vB, times, times.map(() => makeValidHash(base, [0, 1, 2, 3, 4])));
  saveRawHashes(deps.db, vC, times, times.map(() => makeValidHash(base, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])));

  await runDedupeAndWait(app, deps);
  const result = await getDuplicates(app);
  assert.equal(result.total, 1);
  assert.deepEqual(
    result.groups[0]!.members.map((member) => member.video.id),
    [vA.id, vB.id],
  );
  assert.equal(result.groups[0]!.members[0]!.isRepresentative, true);
});

test('무시한 묶음은 즉시 삭제되고 다시 검사해도 나타나지 않는다', async (t) => {
  const { app, deps, makeVideo, videosDir } = await createTestApp(t);
  const folderId = ensureFolder(deps.db, videosDir);

  // exact 묶음 1개
  const ex1 = makeVideo('ex1.mp4', { seconds: 1 });
  const ex2 = join(videosDir, 'ex2.mp4');
  copyFileSync(ex1, ex2);
  const st = statSync(ex1);
  const qh = quickFileTag(ex1);
  insertVideo(deps.db, { folderId, path: ex1, sizeBytes: st.size, mtimeMs: st.mtimeMs, quickHash: qh });
  insertVideo(deps.db, { folderId, path: ex2, sizeBytes: st.size, mtimeMs: st.mtimeMs, quickHash: qh });

  // similar 묶음 1개
  const s1 = insertVideo(deps.db, { folderId, path: 'X:\\v\\s1.mp4', durationSec: 10 });
  const s2 = insertVideo(deps.db, { folderId, path: 'X:\\v\\s2.mp4', durationSec: 10 });
  const times = evenTimes(10, 10);
  const hashes = times.map((_, i) => makeValidHash(0x0f0f0f0f0f0f0f0fn + BigInt(i), []));
  saveRawHashes(deps.db, s1, times, hashes);
  saveRawHashes(deps.db, s2, times, hashes);

  await runDedupeAndWait(app, deps);
  const initial = await getDuplicates(app);
  assert.equal(initial.total, 2);

  for (const group of initial.groups) {
    const res = await app.inject({ method: 'POST', url: API.ignoreDuplicate(group.id) });
    assert.equal(res.statusCode, 200, res.body);
  }
  assert.equal((await app.inject({ method: 'POST', url: API.ignoreDuplicate(999999) })).statusCode, 404);
  assert.equal((await getDuplicates(app)).total, 0);

  const ignores = deps.db.prepare('SELECT COUNT(*) AS n FROM duplicate_ignores').get() as { n: number };
  assert.equal(ignores.n, 2);

  await runDedupeAndWait(app, deps);
  assert.equal((await getDuplicates(app)).total, 0);
});

test('작업 취소 시 이전 중복 검사 결과를 그대로 유지한다', async (t) => {
  let blockVerify = false;
  let verifyStarted!: () => void;
  const startedPromise = new Promise<void>((resolve) => {
    verifyStarted = resolve;
  });

  const blockingExtractor: FrameExtractor = {
    async extractAt(_video, _times, options) {
      if (!blockVerify) return [];
      verifyStarted();
      return await new Promise<Frame[]>((_, reject) => {
        options.signal?.addEventListener('abort', () => reject(options.signal?.reason ?? new Error('취소됨')), { once: true });
      });
    },
  };

  const { app, deps } = await createTestApp(t, { overrides: { frames: blockingExtractor } });
  const folderId = ensureFolder(deps.db);
  const times = evenTimes(10, 10);
  const baseHashes = times.map((_, i) => makeValidHash(0x2222222222222222n + BigInt(i), []));

  const v1 = insertVideo(deps.db, { folderId, path: 'X:\\v\\1.mp4', durationSec: 10 });
  const v2 = insertVideo(deps.db, { folderId, path: 'X:\\v\\2.mp4', durationSec: 10 });
  saveRawHashes(deps.db, v1, times, baseHashes);
  saveRawHashes(deps.db, v2, times, baseHashes);

  await runDedupeAndWait(app, deps);
  const before = await getDuplicates(app);
  assert.equal(before.total, 1);

  // 2차 검사에서 시간차 재확인에 들어가도록 애매한 쌍(유사도 ~0.80, 길이 차 5초) 추가
  const v3 = insertVideo(deps.db, { folderId, path: 'X:\\v\\3.mp4', durationSec: 15 });
  const v4 = insertVideo(deps.db, { folderId, path: 'X:\\v\\4.mp4', durationSec: 10 });
  saveRawHashes(deps.db, v3, evenTimes(15, 10), baseHashes);
  const flip25 = Array.from({ length: 25 }, (_, bit) => bit);
  saveRawHashes(
    deps.db,
    v4,
    times,
    baseHashes.map((h, i) => (i < 5 ? makeValidHash(h, flip25) : h)),
  );

  blockVerify = true;
  const startRes = await app.inject({ method: 'POST', url: API.dedupe });
  const job = startRes.json<Job>();
  await Promise.race([
    startedPromise,
    deps.jobs.idle().then(() => {
      throw new Error('extractAt이 호출되기 전에 작업이 종료되었습니다.');
    }),
  ]);

  assert.ok(deps.jobs.cancel(job.id));
  await deps.jobs.idle();

  const finished = deps.jobs.list().find((item) => item.id === job.id)!;
  assert.equal(finished.status, 'cancelled');

  const after = await getDuplicates(app);
  assert.equal(after.total, 1);
  assert.equal(after.groups[0]!.id, before.groups[0]!.id);
});

test('오래된 해시, algo 불일치, missing 영상을 제외하고 조회 시 대표 재선정 및 정렬을 수행한다', async (t) => {
  const { app, deps } = await createTestApp(t);
  const folderId = ensureFolder(deps.db);
  const times = evenTimes(10, 10);
  const h1 = times.map((_, i) => makeValidHash(0x3333333333333333n + BigInt(i), []));
  const h2 = times.map((_, i) => makeValidHash(0x4444444444444444n + BigInt(i), []));

  // 묶음 1 (확보 용량 3000): 3개 영상
  const a1 = insertVideo(deps.db, { folderId, path: 'X:\\v\\a1.mp4', width: 1920, height: 1080, bitRate: 5000, sizeBytes: 5000 });
  const a2 = insertVideo(deps.db, { folderId, path: 'X:\\v\\a2.mp4', width: 1280, height: 720, bitRate: 3000, sizeBytes: 2000 });
  const a3 = insertVideo(deps.db, { folderId, path: 'X:\\v\\a3.mp4', width: 640, height: 360, bitRate: 1000, sizeBytes: 1000 });
  saveRawHashes(deps.db, a1, times, h1);
  saveRawHashes(deps.db, a2, times, h1);
  saveRawHashes(deps.db, a3, times, h1);

  // 묶음 2 (확보 용량 8000): 2개 영상
  const b1 = insertVideo(deps.db, { folderId, path: 'X:\\v\\b1.mp4', width: 1920, height: 1080, sizeBytes: 9000 });
  const b2 = insertVideo(deps.db, { folderId, path: 'X:\\v\\b2.mp4', width: 1280, height: 720, sizeBytes: 8000 });
  saveRawHashes(deps.db, b1, times, h2);
  saveRawHashes(deps.db, b2, times, h2);

  // 제외 대상: missing, source_size 불일치, source_mtime_ms 불일치, algo 불일치
  const staleSize = insertVideo(deps.db, { folderId, path: 'X:\\v\\stale-size.mp4', sizeBytes: 1000 });
  const staleMtime = insertVideo(deps.db, { folderId, path: 'X:\\v\\stale-mtime.mp4', mtimeMs: 2000 });
  const staleAlgo = insertVideo(deps.db, { folderId, path: 'X:\\v\\stale-algo.mp4' });
  const missingV = insertVideo(deps.db, { folderId, path: 'X:\\v\\missing.mp4', status: 'missing' });
  saveRawHashes(deps.db, staleSize, times, h1, HASH_ALGO, 999, staleSize.mtimeMs);
  saveRawHashes(deps.db, staleMtime, times, h1, HASH_ALGO, staleMtime.sizeBytes, 999);
  saveRawHashes(deps.db, staleAlgo, times, h1, 'old-algo-v0');
  saveRawHashes(deps.db, missingV, times, h1);

  await runDedupeAndWait(app, deps);

  const all = await getDuplicates(app);
  assert.equal(all.total, 2);
  assert.deepEqual(
    all.groups.map((g) => g.reclaimableBytes),
    [8000, 3000],
  );
  assert.equal(all.groups[1]!.members.length, 3);

  const page = await getDuplicates(app, 'offset=1&limit=1');
  assert.equal(page.total, 2);
  assert.equal(page.groups.length, 1);
  assert.equal(page.groups[0]!.reclaimableBytes, 3000);

  // 묶음 1의 대표 a1이 missing이 되면 a2가 새 대표가 된다.
  deps.db.prepare("UPDATE videos SET status = 'missing' WHERE id = ?").run(a1.id);
  const afterMissingRep = await getDuplicates(app);
  const groupA = afterMissingRep.groups[1]!;
  assert.equal(groupA.members.length, 2);
  assert.equal(groupA.members[0]!.video.id, a2.id);
  assert.equal(groupA.members[0]!.isRepresentative, true);
  assert.equal(groupA.members[0]!.similarity, 1);
  assert.equal(groupA.reclaimableBytes, 1000);

  // a2까지 missing이 되면 남은 영상이 1개뿐이므로 묶음에서 제외된다.
  deps.db.prepare("UPDATE videos SET status = 'missing' WHERE id = ?").run(a2.id);
  const afterOneLeft = await getDuplicates(app);
  assert.equal(afterOneLeft.total, 1);
  assert.equal(afterOneLeft.groups[0]!.reclaimableBytes, 8000);
});

for (const removed of [0, 1]) {
  test(`검사 중 ${removed === 0 ? '대표' : '일반'} 영상 삭제 시 남은 직접 일치 쌍만 저장한다`, async (t) => {
    const { app, deps } = await createTestApp(t, { overrides: { frames: { async extractAt() { return []; } } } });
    const folderId = ensureFolder(deps.db);
    const times = evenTimes(10, 10);
    // 첫 영상만 두 사본 모두와 일치한다. 나머지 둘은 서로 10비트 차이다.
    const videos = [[], [0, 1, 2, 3, 4], [5, 6, 7, 8, 9]].map((bits, i) => {
      const video = insertVideo(deps.db, { folderId, path: `clip-${i}.mp4`, width: 1920 - i * 320 });
      saveRawHashes(deps.db, video, times, times.map(() => makeValidHash(0x5555555555555555n, bits)));
      return video;
    });
    let deleted = false;
    await runDedupe(deps, {
      signal: new AbortController().signal,
      progress({ message }) {
        if (message === '유사 장면 비교 중' && !deleted) {
          deleted = deps.db.prepare('DELETE FROM videos WHERE id = ?').run(videos[removed]!.id).changes === 1;
        }
      },
    });
    assert.ok(deleted);
    const { groups } = await getDuplicates(app);
    assert.deepEqual(groups.map(g => g.members.map(m => m.video.id)), removed === 0 ? [] : [[videos[0]!.id, videos[2]!.id]]);
    assert.equal(deps.db.prepare('SELECT id FROM duplicate_groups').all().length, groups.length);
  });
}

test('완전 일치 대표 삭제 시 품질순으로 다시 선정하고 한 편만 남으면 저장하지 않는다', async (t) => {
  const { app, deps, makeVideo, videosDir } = await createTestApp(t);
  const folderId = ensureFolder(deps.db, videosDir);
  const source = makeVideo('source.mp4');
  const ids = [1920, 640, 1280].map(width => {
    const path = join(videosDir, `${width}.mp4`);
    copyFileSync(source, path);
    return insertVideo(deps.db, { folderId, path, width, quickHash: quickFileTag(path), sizeBytes: statSync(path).size }).id;
  });
  for (const index of [0, 2]) {
    await runDedupe(deps, {
      signal: new AbortController().signal,
      progress({ message }) {
        if (message === '유사 장면 비교 중') deps.db.prepare('DELETE FROM videos WHERE id = ?').run(ids[index]!);
      },
    });
    const rows = deps.db.prepare('SELECT video_id, is_representative FROM duplicate_members ORDER BY is_representative DESC').all();
    assert.deepEqual(rows.map(r => [r.video_id, r.is_representative]), index === 0 ? [[ids[2], 1], [ids[1], 0]] : []);
    assert.equal((await getDuplicates(app)).total, index === 0 ? 1 : 0);
    assert.equal(deps.db.prepare('SELECT id FROM duplicate_groups').all().length, index === 0 ? 1 : 0);
  }
});

test('성능: 영상 5,000개(장면 100개씩 무작위 해시) 비교 시간 측정 및 비교 중 API 응답성', async (t) => {
  const { app, deps } = await createTestApp(t);
  const folderId = ensureFolder(deps.db);
  const VIDEO_COUNT = 5000;
  const FRAME_COUNT = 100;
  const times = evenTimes(100, FRAME_COUNT);
  const timesJson = JSON.stringify(times);

  const randomBytes = Buffer.allocUnsafe(VIDEO_COUNT * FRAME_COUNT * 8);
  randomFillSync(randomBytes);
  // 모든 해시의 bit 63을 1로 설정해 유효 해시(단색 아님)로 만든다.
  for (let i = 0; i < VIDEO_COUNT * FRAME_COUNT; i++) {
    randomBytes[i * 8 + 7] = randomBytes[i * 8 + 7]! | 0x80;
  }

  const compareInputs: { id: number; durationSec: number; timesSec: number[]; hi: Uint32Array; lo: Uint32Array }[] = [];
  transaction(deps.db, () => {
    const insVideo = deps.db.prepare(
      `INSERT INTO videos (folder_id, path, file_name, size_bytes, mtime_ms, duration_sec, width, height, bit_rate, status, added_at)
       VALUES (?, ?, ?, 1000, 1000, 100, 1280, 720, 1000, 'ok', 0)`,
    );
    const insHash = deps.db.prepare(
      `INSERT INTO frame_hashes (video_id, algo, times_sec, hashes, source_size, source_mtime_ms)
       VALUES (?, ?, ?, ?, 1000, 1000)`,
    );
    for (let i = 0; i < VIDEO_COUNT; i++) {
      const { lastInsertRowid } = insVideo.run(folderId, `X:\\bench\\v${i}.mp4`, `v${i}.mp4`);
      const id = Number(lastInsertRowid);
      const slice = randomBytes.subarray(i * FRAME_COUNT * 8, (i + 1) * FRAME_COUNT * 8);
      insHash.run(id, HASH_ALGO, timesJson, slice);
      const { hi, lo } = decodeHashesToU32(slice);
      compareInputs.push({ id, durationSec: 100, timesSec: times, hi, lo });
    }
  });

  // 순수 비교 시간 측정
  const pureStart = performance.now();
  const pureRes = await compareSimilarVideos(
    compareInputs,
    { threshold: 0.9 },
    { signal: new AbortController().signal, progress() {} },
  );
  const pureMs = performance.now() - pureStart;
  assert.equal(pureRes.confirmed.length, 0);
  assert.equal(pureRes.ambiguous.length, 0);

  // POST /api/dedupe 전체 시간 및 비교 중 API 동시 응답성 측정
  const apiStart = performance.now();
  const startRes = await app.inject({ method: 'POST', url: API.dedupe });
  assert.equal(startRes.statusCode, 200);
  const job = startRes.json<Job>();

  let finished = false;
  const idlePromise = deps.jobs.idle().then(() => {
    finished = true;
  });

  let apiCalls = 0;
  let maxLatencyMs = 0;
  while (!finished) {
    const reqStart = performance.now();
    const res = await app.inject({ url: API.jobs });
    const latency = performance.now() - reqStart;
    assert.equal(res.statusCode, 200);
    if (latency > maxLatencyMs) maxLatencyMs = latency;
    apiCalls++;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  await idlePromise;
  const totalMs = performance.now() - apiStart;

  const doneJob = deps.jobs.list().find((item) => item.id === job.id)!;
  assert.equal(doneJob.status, 'done');
  assert.equal((await getDuplicates(app)).total, 0);

  console.log(
    `[bench] 5000 videos x 100 frames | pureCompare=${pureMs.toFixed(1)}ms | endToEnd=${totalMs.toFixed(1)}ms | apiCalls=${apiCalls} | maxApiLatency=${maxLatencyMs.toFixed(1)}ms`,
  );
  assert.ok(apiCalls >= 1, '비교 중 API 응답성 검증이 최소 1회 이상 실행되어야 한다');
});

test('성능: 길이 차이가 60초 이내인 무관한 영상 5,000개의 시간 이동 비교', async () => {
  // 동일한 해시 입력으로 재측정할 수 있도록 시드를 고정한다.
  let state = 91307;
  function next() {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return state >>> 0;
  }
  const inputs = Array.from({ length: 5000 }, (_, id) => {
    const durationSec = 100 + (id % 61);
    return {
      id, durationSec, timesSec: evenTimes(durationSec, 100),
      hi: Uint32Array.from({ length: 100 }, () => next() | 0x80000000),
      lo: Uint32Array.from({ length: 100 }, next),
    };
  });
  const start = performance.now();
  const result = await compareSimilarVideos(inputs, { threshold: 0.9 }, {
    signal: new AbortController().signal, progress() {},
  });
  console.log(`[성능] 100~160초 비교 ${(performance.now() - start).toFixed(1)}ms, 확정 ${result.confirmed.length}쌍, 재확인 ${result.ambiguous.length}쌍`);
  assert.equal(result.confirmed.length, 0);
  assert.equal(result.ambiguous.length, 0);
});
