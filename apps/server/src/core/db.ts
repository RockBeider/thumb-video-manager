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
];

export function openDb(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const { user_version: current } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  if (current > MIGRATIONS.length) {
    db.close();
    throw new Error(`DB 버전(${current})이 프로그램이 지원하는 버전(${MIGRATIONS.length})보다 높습니다.`);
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
