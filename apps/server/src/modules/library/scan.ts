import type { DatabaseSync } from 'node:sqlite';
import { basename, sep } from 'node:path';
import type { CoreDeps, JobContext } from '../../core/contracts.ts';
import { transaction } from '../../core/db.ts';
import { probeVideo, type VideoMeta } from './probe.ts';
import { quickHash } from './quick-hash.ts';
import { walkVideos, type FoundFile } from './walk.ts';

const CONCURRENCY = 8;

interface KnownVideo {
  id: number;
  path: string;
  size_bytes: number;
  mtime_ms: number;
  quick_hash: string | null;
  status: string;
}

export interface ScanSummary {
  added: number;
  updated: number;
  moved: number;
  missing: number;
  failed: number;
  /** 새로 추가되거나 내용이 바뀐 정상 영상 번호 */
  changedIds: number[];
}

const EMPTY_META: VideoMeta = {
  durationSec: null,
  width: null,
  height: null,
  fps: null,
  videoCodec: null,
  audioCodec: null,
  bitRate: null,
};

const key = (path: string) => path.toLowerCase();

export async function scanFolders(core: CoreDeps, folderIds: number[], ctx: JobContext): Promise<ScanSummary> {
  // ffprobe 없이 진행하면 모든 영상이 오류로 기록되므로 먼저 확인한다.
  if (!core.ffmpeg.locate('ffprobe')) throw new Error('ffprobe 실행 파일을 찾을 수 없습니다. 설정에서 경로를 지정하세요.');

  const { db } = core;
  const summary: ScanSummary = { added: 0, updated: 0, moved: 0, missing: 0, failed: 0, changedIds: [] };
  const unreachable: string[] = [];
  const work: { folderId: number; file: FoundFile; known: KnownVideo | undefined }[] = [];
  const setStatus = db.prepare('UPDATE videos SET status = ?, error = NULL WHERE id = ?');

  for (const folderId of folderIds) {
    const folder = db.prepare('SELECT path FROM folders WHERE id = ?').get(folderId) as { path: string } | undefined;
    if (!folder) continue;
    ctx.progress({ message: `파일 찾는 중: ${folder.path}` });

    let walked;
    try {
      walked = await walkVideos(folder.path, core.settings.get().videoExtensions, ctx.signal);
    } catch (error) {
      ctx.signal.throwIfAborted();
      // 외장 드라이브가 빠진 경우 등. 영상을 사라진 것으로 처리하지 않고 건너뛴다.
      unreachable.push(error instanceof Error ? error.message : folder.path);
      continue;
    }

    const known = new Map(
      (db.prepare('SELECT id, path, size_bytes, mtime_ms, quick_hash, status FROM videos WHERE folder_id = ?').all(folderId) as unknown as KnownVideo[]).map(
        (row) => [key(row.path), row],
      ),
    );
    const seen = new Set<string>();
    const blocked = walked.unreadable.map(key);

    transaction(db, () => {
      for (const file of walked.files) {
        const row = known.get(key(file.path));
        seen.add(key(file.path));
        if (row && row.size_bytes === file.size && row.mtime_ms === file.mtimeMs && row.quick_hash) {
          if (row.status === 'missing') setStatus.run('ok', row.id);
          continue;
        }
        work.push({ folderId, file, known: row });
      }
      for (const [path, row] of known) {
        if (seen.has(path) || row.status === 'missing') continue;
        if (blocked.some((b) => path === b || path.startsWith(b + sep))) continue;
        setStatus.run('missing', row.id);
        summary.missing++;
      }
      db.prepare('UPDATE folders SET last_scanned_at = ? WHERE id = ?').run(Date.now(), folderId);
    });
  }

  let processed = 0;
  ctx.progress({ processed, total: work.length, message: '영상 정보 읽는 중' });
  await forEachLimit(work, CONCURRENCY, async ({ folderId, file, known }) => {
    ctx.signal.throwIfAborted();
    const { hash, meta, error } = await inspect(core, file, ctx.signal);
    ctx.signal.throwIfAborted();
    if (error) summary.failed++;

    const target = known ?? (hash ? findMoved(db, file, hash) : undefined);
    if (target) {
      updateVideo(db, target.id, folderId, file, hash, meta, error);
      if (known) {
        summary.updated++;
        if (!error) summary.changedIds.push(target.id);
      } else {
        summary.moved++;
        summary.missing = Math.max(0, summary.missing - 1);
      }
    } else {
      const id = insertVideo(db, folderId, file, hash, meta, error);
      summary.added++;
      if (!error) summary.changedIds.push(id);
    }
    ctx.progress({ processed: ++processed });
  });

  const text = `추가 ${summary.added}, 변경 ${summary.updated}, 이동 ${summary.moved}, 없어짐 ${summary.missing}, 읽기 실패 ${summary.failed}`;
  ctx.progress({ message: text });
  if (unreachable.length) throw new Error([...unreachable, text].join(' / '));
  return summary;
}

async function inspect(core: CoreDeps, file: FoundFile, signal: AbortSignal) {
  let hash: string | null = null;
  try {
    hash = await quickHash(file.path, file.size);
    return { hash, meta: await probeVideo(core.ffmpeg, file.path, signal), error: null };
  } catch (error) {
    return { hash, meta: EMPTY_META, error: error instanceof Error ? error.message : String(error) };
  }
}

/** 내용이 같은 영상이 사라진 상태라면 이동이나 이름 변경으로 보고 기존 커버와 기록을 유지한다. */
function findMoved(db: DatabaseSync, file: FoundFile, hash: string): { id: number } | undefined {
  return db
    .prepare("SELECT id FROM videos WHERE status = 'missing' AND quick_hash = ? AND size_bytes = ? ORDER BY id LIMIT 1")
    .get(hash, file.size) as { id: number } | undefined;
}

const values = (folderId: number, file: FoundFile, hash: string | null, m: VideoMeta, error: string | null) => [
  folderId,
  file.path,
  basename(file.path),
  file.size,
  file.mtimeMs,
  hash,
  m.durationSec,
  m.width,
  m.height,
  m.fps,
  m.videoCodec,
  m.audioCodec,
  m.bitRate === null ? null : Math.round(m.bitRate),
  error ? 'error' : 'ok',
  error,
];

function insertVideo(db: DatabaseSync, ...args: Parameters<typeof values>): number {
  const { lastInsertRowid } = db.prepare(
    `INSERT INTO videos (folder_id, path, file_name, size_bytes, mtime_ms, quick_hash, duration_sec, width, height, fps,
       video_codec, audio_codec, bit_rate, status, error, added_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(...values(...args), Date.now());
  return Number(lastInsertRowid);
}

function updateVideo(db: DatabaseSync, id: number, ...args: Parameters<typeof values>): void {
  db.prepare(
    `UPDATE videos SET folder_id = ?, path = ?, file_name = ?, size_bytes = ?, mtime_ms = ?, quick_hash = ?, duration_sec = ?,
       width = ?, height = ?, fps = ?, video_codec = ?, audio_codec = ?, bit_rate = ?, status = ?, error = ?
     WHERE id = ?`,
  ).run(...values(...args), id);
}

/** 하나라도 실패하면 새 항목을 시작하지 않고, 진행 중인 항목이 끝난 뒤 거부한다. */
async function forEachLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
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
  const rejected = results.find((r) => r.status === 'rejected');
  if (rejected) throw rejected.reason;
}
