import { rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

// 배열의 순서가 스키마 버전이다. 배포된 항목은 수정하지 말고 뒤에 추가한다.
const MIGRATIONS = [
  `
  CREATE TABLE folders (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL UNIQUE COLLATE NOCASE,
    added_at INTEGER NOT NULL,
    last_scanned_at INTEGER
  );

  CREATE TABLE videos (
    id INTEGER PRIMARY KEY,
    folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    path TEXT NOT NULL UNIQUE COLLATE NOCASE,
    file_name TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    mtime_ms INTEGER NOT NULL,
    quick_hash TEXT,
    duration_sec REAL,
    width INTEGER,
    height INTEGER,
    fps REAL,
    video_codec TEXT,
    audio_codec TEXT,
    bit_rate INTEGER,
    status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'error', 'missing')),
    error TEXT,
    added_at INTEGER NOT NULL
  );
  CREATE INDEX videos_folder ON videos(folder_id);
  CREATE INDEX videos_quick_hash ON videos(quick_hash);

  CREATE TABLE video_assets (
    video_id INTEGER PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
    cover_file TEXT,
    cover_source TEXT CHECK (cover_source IN ('auto', 'frame', 'upload')),
    cover_time_sec REAL,
    cover_candidates TEXT,
    sprite_file TEXT,
    sprite_info TEXT,
    version INTEGER NOT NULL DEFAULT 1,
    source_size INTEGER,
    source_mtime_ms INTEGER
  );

  CREATE TABLE frame_hashes (
    video_id INTEGER PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
    algo TEXT NOT NULL,
    times_sec TEXT NOT NULL,
    hashes BLOB NOT NULL,
    source_size INTEGER NOT NULL,
    source_mtime_ms INTEGER NOT NULL
  );

  CREATE TABLE content_hashes (
    video_id INTEGER PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
    sha256 TEXT NOT NULL,
    source_size INTEGER NOT NULL,
    source_mtime_ms INTEGER NOT NULL
  );

  CREATE TABLE duplicate_groups (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('exact', 'similar')),
    created_at INTEGER NOT NULL
  );
  CREATE TABLE duplicate_members (
    group_id INTEGER NOT NULL REFERENCES duplicate_groups(id) ON DELETE CASCADE,
    video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    similarity REAL NOT NULL,
    is_representative INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (group_id, video_id)
  );
  CREATE INDEX duplicate_members_video ON duplicate_members(video_id);
  CREATE TABLE duplicate_ignores (
    video_a INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    video_b INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    PRIMARY KEY (video_a, video_b),
    CHECK (video_a < video_b)
  );

  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  `
  CREATE TABLE video_groups (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE group_folders (
    group_id INTEGER NOT NULL REFERENCES video_groups(id) ON DELETE CASCADE,
    path TEXT NOT NULL COLLATE NOCASE,
    PRIMARY KEY (group_id, path)
  );
  -- excluded가 0이면 직접 지정한 영상, 1이면 폴더 지정에서 뺀 영상
  CREATE TABLE group_videos (
    group_id INTEGER NOT NULL REFERENCES video_groups(id) ON DELETE CASCADE,
    video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    excluded INTEGER NOT NULL CHECK (excluded IN (0, 1)),
    PRIMARY KEY (group_id, video_id)
  );
  CREATE INDEX group_videos_video ON group_videos(video_id);
  `,
];

export function openDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const { user_version: current } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  if (current > MIGRATIONS.length) {
    db.close();
    throw new Error(`DB 버전(${current})이 프로그램이 지원하는 버전(${MIGRATIONS.length})보다 높습니다.`);
  }
  if (current > 0 && current < MIGRATIONS.length) {
    // 새 버전으로 바꾼 DB는 이전 프로그램에서 열리지 않으므로 원래 상태를 남긴다.
    const backup = `${file}.v${current}.bak`;
    rmSync(backup, { force: true });
    db.prepare('VACUUM INTO ?').run(backup);
  }
  for (let v = current; v < MIGRATIONS.length; v++) {
    transaction(db, () => {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
  return db;
}

/** 동기 함수만 받는다. 안에서 await 하면 다른 요청의 쓰기가 섞인다. */
export function transaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
