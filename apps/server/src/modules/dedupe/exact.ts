import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type { CoreDeps, JobContext } from '../../core/contracts.ts';
import { type BuiltGroup, type QualityInfo, type SimilarityEdge, groupByRepresentative, pairKey } from './grouping.ts';
import { HASH_ALGO } from './phash.ts';

interface ExactCandidateRow {
  id: number;
  path: string;
  size_bytes: number;
  mtime_ms: number;
  quick_hash: string;
  width: number | null;
  height: number | null;
  bit_rate: number | null;
  status: string;
}

interface ContentHashRow {
  sha256: string;
  source_size: number;
  source_mtime_ms: number;
}

export interface ExactResult {
  groups: BuiltGroup[];
  excludedFromSimilar: Set<number>;
}

/** 크기와 quick_hash가 같은 후보만 전체 SHA-256으로 확인해 완전 일치 묶음을 만든다. */
export async function resolveExactGroups(
  core: CoreDeps,
  ignoredPairs: ReadonlySet<string>,
  ctx: JobContext,
): Promise<ExactResult> {
  const { db } = core;
  const rows = db
    .prepare(
      `SELECT id, path, size_bytes, mtime_ms, quick_hash, width, height, bit_rate, status
       FROM videos
       WHERE status <> 'missing' AND quick_hash IS NOT NULL`,
    )
    .all() as unknown as ExactCandidateRow[];

  const buckets = new Map<string, ExactCandidateRow[]>();
  for (const row of rows) {
    const key = `${row.size_bytes}:${row.quick_hash}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = [];
      buckets.set(key, bucket);
    }
    bucket.push(row);
  }

  const candidates: ExactCandidateRow[] = [];
  const candidateBuckets: ExactCandidateRow[][] = [];
  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue;
    let hasUnignoredPair = false;
    for (let i = 0; i < bucket.length && !hasUnignoredPair; i++) {
      for (let j = i + 1; j < bucket.length; j++) {
        if (!ignoredPairs.has(pairKey(bucket[i]!.id, bucket[j]!.id))) {
          hasUnignoredPair = true;
          break;
        }
      }
    }
    if (!hasUnignoredPair) continue;
    candidateBuckets.push(bucket);
    for (const row of bucket) candidates.push(row);
  }

  if (candidates.length === 0) {
    return { groups: [], excludedFromSimilar: new Set() };
  }

  const readCache = db.prepare('SELECT sha256, source_size, source_mtime_ms FROM content_hashes WHERE video_id = ?');
  const writeCache = db.prepare(`
    INSERT INTO content_hashes (video_id, sha256, source_size, source_mtime_ms)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (video_id) DO UPDATE SET
      sha256 = excluded.sha256,
      source_size = excluded.source_size,
      source_mtime_ms = excluded.source_mtime_ms
  `);
  const shaById = new Map<number, string>();
  const videoMap = new Map<number, QualityInfo>();

  ctx.progress({ processed: 0, total: candidates.length, message: '완전 일치 파일 해시 계산 중' });
  let processed = 0;
  for (const row of candidates) {
    ctx.signal.throwIfAborted();
    videoMap.set(row.id, {
      id: row.id,
      width: row.width,
      height: row.height,
      bitRate: row.bit_rate,
      sizeBytes: row.size_bytes,
    });

    const cached = readCache.get(row.id) as unknown as ContentHashRow | undefined;
    if (cached && cached.source_size === row.size_bytes && cached.source_mtime_ms === row.mtime_ms) {
      shaById.set(row.id, cached.sha256);
    } else {
      try {
        const sha = await computeSha256(row.path, ctx.signal);
        ctx.signal.throwIfAborted();
        writeCache.run(row.id, sha, row.size_bytes, row.mtime_ms);
        shaById.set(row.id, sha);
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        // 개별 파일을 읽지 못해도 나머지 검사는 계속 진행한다.
      }
    }
    ctx.progress({ processed: ++processed });
  }

  const edges: SimilarityEdge[] = [];
  for (const bucket of candidateBuckets) {
    const bySha = new Map<string, number[]>();
    for (const row of bucket) {
      const sha = shaById.get(row.id);
      if (!sha) continue;
      let ids = bySha.get(sha);
      if (!ids) {
        ids = [];
        bySha.set(sha, ids);
      }
      ids.push(row.id);
    }
    for (const ids of bySha.values()) {
      if (ids.length < 2) continue;
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          edges.push({ videoA: ids[i]!, videoB: ids[j]!, similarity: 1 });
        }
      }
    }
  }

  const groups = groupByRepresentative('exact', videoMap, edges, 1, ignoredPairs);
  const excludedFromSimilar = new Set<number>();
  if (groups.length > 0) {
    const validHashRows = db
      .prepare(
        `SELECT fh.video_id
         FROM frame_hashes fh
         JOIN videos v ON v.id = fh.video_id
         WHERE v.status = 'ok' AND fh.algo = ? AND fh.source_size = v.size_bytes AND fh.source_mtime_ms = v.mtime_ms`,
      )
      .all(HASH_ALGO) as unknown as { video_id: number }[];
    const hasValidHash = new Set(validHashRows.map((row) => row.video_id));

    for (const group of groups) {
      const keeper = group.members.find((member) => hasValidHash.has(member.videoId));
      for (const member of group.members) {
        if (!keeper || member.videoId !== keeper.videoId) {
          excludedFromSimilar.add(member.videoId);
        }
      }
    }
  }

  return { groups, excludedFromSimilar };
}

function computeSha256(filePath: string, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    const onAbort = () => stream.destroy(signal.reason instanceof Error ? signal.reason : new Error('취소됨'));
    const cleanup = () => signal.removeEventListener('abort', onAbort);

    signal.addEventListener('abort', onAbort, { once: true });
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', (error) => {
      cleanup();
      reject(error);
    });
    stream.on('end', () => {
      cleanup();
      resolve(hash.digest('hex'));
    });
  });
}

