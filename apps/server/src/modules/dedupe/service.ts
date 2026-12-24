import type { DuplicateGroup, DuplicateKind, DuplicateListResult, DuplicateMember, GroupFilter, Video } from '@tvm/shared';
import type { AppDeps, CoreDeps, JobContext } from '../../core/contracts.ts';
import { transaction } from '../../core/db.ts';
import { HttpError } from '../../core/errors.ts';
import { groupFilter } from '../../core/groups.ts';
import { toVideoItem } from '../../core/videos.ts';
import type { SimilarVideoInput } from './compare-core.ts';
import { compareSimilarVideos } from './compare.ts';
import { resolveExactGroups } from './exact.ts';
import { type QualityInfo, compareQualityDesc, groupByRepresentative, pairKey } from './grouping.ts';
import { type HashData, verifyTrimmedPair } from './offset-verify.ts';
import { HASH_ALGO, decodeHashesToU32 } from './phash.ts';

interface IgnoreRow {
  video_a: number;
  video_b: number;
}

interface HashRow extends Record<string, unknown> {
  times_sec: string;
  hashes: Uint8Array;
}

interface DuplicateJoinRow extends Record<string, unknown> {
  group_id: number;
  group_kind: DuplicateKind;
  member_similarity: number;
  member_is_rep: number;
  in_group: number;
}

function loadIgnoredPairs(core: CoreDeps): Set<string> {
  const rows = core.db.prepare('SELECT video_a, video_b FROM duplicate_ignores').all() as unknown as IgnoreRow[];
  return new Set(rows.map((row) => pairKey(row.video_a, row.video_b)));
}

/** 중복 검사 전체 흐름: exact -> similar 1차 비교 -> 시간차 재확인 -> 단일 트랜잭션 교체. */
export async function runDedupe(deps: AppDeps, ctx: JobContext): Promise<void> {
  const ignoredPairs = loadIgnoredPairs(deps);

  ctx.progress({ processed: 0, message: '완전 일치 파일 검사 중' });
  const { groups: exactGroups, excludedFromSimilar } = await resolveExactGroups(deps, ignoredPairs, ctx);
  ctx.signal.throwIfAborted();

  const rows = deps.db
    .prepare(
      `SELECT v.*, fh.times_sec, fh.hashes
       FROM frame_hashes fh
       JOIN videos v ON v.id = fh.video_id
       WHERE v.status = 'ok' AND fh.algo = ? AND fh.source_size = v.size_bytes AND fh.source_mtime_ms = v.mtime_ms`,
    )
    .all(HASH_ALGO) as unknown as HashRow[];

  const similarInputs: SimilarVideoInput[] = [];
  const videoById = new Map<number, Video>();
  const qualityById = new Map<number, QualityInfo>();
  const hashById = new Map<number, HashData>();

  for (const row of rows) {
    const id = row.id as number;
    if (excludedFromSimilar.has(id)) continue;

    let timesSec: number[];
    try {
      timesSec = JSON.parse(row.times_sec) as number[];
    } catch {
      continue;
    }
    const { hi, lo } = decodeHashesToU32(row.hashes);
    if (hi.length === 0) continue;

    const video: Video = toVideoItem(row);
    videoById.set(id, video);
    qualityById.set(id, {
      id,
      durationSec: video.durationSec,
      width: video.width,
      height: video.height,
      bitRate: video.bitRate,
      sizeBytes: video.sizeBytes,
    });
    hashById.set(id, { timesSec, hi, lo });
    similarInputs.push({ id, durationSec: video.durationSec, timesSec, hi, lo });
  }

  const threshold = deps.settings.get().similarityThreshold;
  ctx.progress({ processed: 0, total: similarInputs.length, message: '유사 장면 비교 중' });
  const { confirmed, ambiguous } = await compareSimilarVideos(similarInputs, { threshold, ignoredPairs }, ctx);

  if (ambiguous.length > 0) {
    ctx.progress({ processed: 0, total: ambiguous.length, message: '시간 차이 재확인 중' });
    const limit = Math.min(4, Math.max(1, deps.settings.get().ffmpegConcurrency));
    let processed = 0;
    await forEachLimit(ambiguous, limit, async (pair) => {
      ctx.signal.throwIfAborted();
      const videoA = videoById.get(pair.videoA);
      const videoB = videoById.get(pair.videoB);
      const hashA = hashById.get(pair.videoA);
      const hashB = hashById.get(pair.videoB);
      if (videoA && videoB && hashA && hashB) {
        const aIsLonger = (videoA.durationSec ?? 0) >= (videoB.durationSec ?? 0);
        const longVideo = aIsLonger ? videoA : videoB;
        const shortVideo = aIsLonger ? videoB : videoA;
        const longHash = aIsLonger ? hashA : hashB;
        const shortHash = aIsLonger ? hashB : hashA;
        const similarity = await verifyTrimmedPair(
          deps,
          longVideo,
          shortVideo,
          longHash,
          shortHash,
          pair.hintDelta,
          ctx.signal,
        );
        if (similarity !== null && similarity >= threshold) {
          confirmed.push({ videoA: pair.videoA, videoB: pair.videoB, similarity });
        }
      }
      ctx.progress({ processed: ++processed });
    });
  }

  ctx.signal.throwIfAborted();

  const counts = transaction(deps.db, () => {
    const live = new Set(deps.db.prepare("SELECT id FROM videos WHERE status <> 'missing'").all().map(row => Number(row.id)));
    // 삭제된 대표를 경유한 연결은 쓰지 않고 남은 영상의 직접 비교 결과로 다시 구성한다.
    for (const id of qualityById.keys()) {
      if (!live.has(id)) qualityById.delete(id);
    }
    const similarGroups = groupByRepresentative('similar', qualityById, confirmed, threshold, ignoredPairs);
    const saved = { exact: 0, similar: 0 };
    deps.db.exec('DELETE FROM duplicate_groups');
    const insertGroup = deps.db.prepare('INSERT INTO duplicate_groups (kind, created_at) VALUES (?, ?)');
    const insertMember = deps.db.prepare(
      'INSERT INTO duplicate_members (group_id, video_id, similarity, is_representative) VALUES (?, ?, ?, ?)',
    );
    const now = Date.now();
    for (const group of [...exactGroups, ...similarGroups]) {
      // 완전 일치 멤버는 이미 품질순이며, 새 대표와 무시된 쌍은 제외한다.
      const members = group.members.filter(m => live.has(m.videoId));
      const rep = members[0];
      if (!rep) continue;
      const others = members.slice(1).filter(m => !ignoredPairs.has(pairKey(rep.videoId, m.videoId)));
      if (!others.length) continue;
      const { lastInsertRowid } = insertGroup.run(group.kind, now);
      const groupId = Number(lastInsertRowid);
      insertMember.run(groupId, rep.videoId, 1, 1);
      for (const member of others) {
        insertMember.run(groupId, member.videoId, member.similarity, 0);
      }
      saved[group.kind]++;
    }
    return saved;
  });

  ctx.progress({ message: `완전 일치 ${counts.exact}묶음, 유사 ${counts.similar}묶음` });
}

/**
 * missing 영상을 제외한 뒤 유효한 묶음을 확보 용량 내림차순으로 반환한다.
 * 그룹으로 거르면 그 그룹의 영상이 하나라도 있는 묶음을 고르고, 비교할 수 있도록 나머지 영상도 함께 준다.
 */
export function listDuplicates(
  core: CoreDeps,
  query: { kind?: DuplicateKind; groupId?: GroupFilter; offset?: number; limit?: number },
): DuplicateListResult {
  const inGroup = query.groupId === undefined ? null : groupFilter(query.groupId);
  const kindFilter = query.kind ? 'AND d.kind = ?' : '';
  const sql = `
    SELECT d.id AS group_id, d.kind AS group_kind, ${inGroup?.sql ?? '1'} AS in_group,
           m.similarity AS member_similarity, m.is_representative AS member_is_rep,
           v.*, a.video_id AS asset_id, a.cover_source, a.cover_time_sec, a.sprite_info, a.version
    FROM duplicate_groups d
    JOIN duplicate_members m ON m.group_id = d.id
    JOIN videos v ON v.id = m.video_id
    LEFT JOIN video_assets a ON a.video_id = v.id
    WHERE v.status <> 'missing' ${kindFilter}
    ORDER BY d.id ASC
  `;
  const rows = core.db
    .prepare(sql)
    .all(...(inGroup?.params ?? []), ...(query.kind ? [query.kind] : [])) as unknown as DuplicateJoinRow[];

  const grouped = new Map<number, { kind: DuplicateKind; members: DuplicateMember[] }>();
  for (const row of rows) {
    let entry = grouped.get(row.group_id);
    if (!entry) {
      entry = { kind: row.group_kind, members: [] };
      grouped.set(row.group_id, entry);
    }
    entry.members.push({
      video: toVideoItem(row),
      similarity: row.member_similarity,
      isRepresentative: row.member_is_rep !== 0,
      ...(inGroup && { inGroup: row.in_group !== 0 }),
    });
  }

  const validGroups: DuplicateGroup[] = [];
  for (const [id, entry] of grouped) {
    const { members } = entry;
    if (members.length <= 1) continue;
    if (inGroup && !members.some((member) => member.inGroup)) continue;

    if (!members.some((member) => member.isRepresentative)) {
      let bestIdx = 0;
      for (let i = 1; i < members.length; i++) {
        if (compareQualityDesc(members[i]!.video, members[bestIdx]!.video) < 0) bestIdx = i;
      }
      const nextRep = members[bestIdx]!;
      nextRep.isRepresentative = true;
      nextRep.similarity = 1;
    }

    members.sort((a, b) => {
      if (a.isRepresentative !== b.isRepresentative) return a.isRepresentative ? -1 : 1;
      return compareQualityDesc(a.video, b.video);
    });

    const reclaimableBytes = members.reduce(
      (sum, member) => sum + (member.isRepresentative ? 0 : member.video.sizeBytes),
      0,
    );
    validGroups.push({ id, kind: entry.kind, members, reclaimableBytes });
  }

  validGroups.sort((a, b) => b.reclaimableBytes - a.reclaimableBytes || a.id - b.id);
  const offset = query.offset ?? 0;
  const limit = query.limit ?? 100;
  return {
    groups: validGroups.slice(offset, offset + limit),
    total: validGroups.length,
  };
}

/** 묶음 내 모든 영상 쌍을 duplicate_ignores에 저장하고 묶음을 지운다. */
export function ignoreDuplicateGroup(core: CoreDeps, groupId: number): void {
  transaction(core.db, () => {
    const exists = core.db.prepare('SELECT id FROM duplicate_groups WHERE id = ?').get(groupId);
    if (!exists) throw new HttpError(404, '중복 묶음을 찾을 수 없습니다.');

    const members = core.db
      .prepare('SELECT video_id FROM duplicate_members WHERE group_id = ?')
      .all(groupId) as unknown as { video_id: number }[];
    const insertIgnore = core.db.prepare('INSERT OR IGNORE INTO duplicate_ignores (video_a, video_b) VALUES (?, ?)');
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const a = members[i]!.video_id;
        const b = members[j]!.video_id;
        insertIgnore.run(a < b ? a : b, a < b ? b : a);
      }
    }
    core.db.prepare('DELETE FROM duplicate_groups WHERE id = ?').run(groupId);
  });
}

async function forEachLimit<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      try {
        await fn(items[next++]!);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  const results = await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, worker));
  const rejected = results.find((result) => result.status === 'rejected');
  if (rejected) throw rejected.reason;
}

