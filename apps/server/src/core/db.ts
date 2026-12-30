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
  `
  CREATE TABLE face_scans (
    video_id INTEGER PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE,
    algo TEXT NOT NULL,
    sheet_file TEXT,
    source_size INTEGER NOT NULL,
    source_mtime_ms INTEGER NOT NULL,
    scanned_at INTEGER NOT NULL
  );
  CREATE TABLE people (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE COLLATE NOCASE,
    -- 1이면 사용자가 손댄 인물이다. 자동으로 다시 묶지 않는다.
    confirmed INTEGER NOT NULL DEFAULT 0 CHECK (confirmed IN (0, 1)),
    cover_face_id INTEGER REFERENCES faces(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX people_cover ON people(cover_face_id);
  -- 한 영상 안에서 같은 사람으로 묶인 얼굴들(등장)
  CREATE TABLE face_tracks (
    id INTEGER PRIMARY KEY,
    video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    person_id INTEGER REFERENCES people(id) ON DELETE SET NULL,
    centroid BLOB NOT NULL
  );
  CREATE INDEX face_tracks_video ON face_tracks(video_id);
  CREATE INDEX face_tracks_person ON face_tracks(person_id);
  -- track_id가 없으면 얼굴 수가 적어 등장으로 치지 않은 얼굴
  CREATE TABLE faces (
    id INTEGER PRIMARY KEY,
    video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    track_id INTEGER REFERENCES face_tracks(id) ON DELETE SET NULL,
    time_sec REAL NOT NULL,
    box TEXT NOT NULL,
    score REAL NOT NULL,
    tile INTEGER NOT NULL,
    embedding BLOB NOT NULL,
    excluded INTEGER NOT NULL DEFAULT 0 CHECK (excluded IN (0, 1))
  );
  CREATE INDEX faces_video ON faces(video_id);
  CREATE INDEX faces_track ON faces(track_id);
  CREATE TABLE people_distinct (
    person_a INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    person_b INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    PRIMARY KEY (person_a, person_b),
    CHECK (person_a < person_b)
  );
  CREATE INDEX people_distinct_b ON people_distinct(person_b);
  CREATE TABLE face_excluded_videos (
    video_id INTEGER PRIMARY KEY REFERENCES videos(id) ON DELETE CASCADE
  );
  `,
  `
  -- 마스크를 썼을 가능성 0~1
  ALTER TABLE faces ADD COLUMN mask REAL NOT NULL DEFAULT 0;
  -- 마스크를 벗은 얼굴이 모자란 등장. 다른 영상의 등장과 자동으로 묶지 않는다.
  ALTER TABLE face_tracks ADD COLUMN masked INTEGER NOT NULL DEFAULT 0 CHECK (masked IN (0, 1));
  -- centroid를 만드는 데 쓴 얼굴 수
  ALTER TABLE face_tracks ADD COLUMN face_count INTEGER NOT NULL DEFAULT 0;
  `,
  `
  CREATE TABLE video_people (
    video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    PRIMARY KEY (video_id, person_id)
  );
  CREATE INDEX video_people_person ON video_people(person_id, video_id);
  `,
  `
  -- 얼굴 시트에서 한 칸의 한 변(px). 저장 크기를 바꾸기 전에 만든 시트는 96이다.
  ALTER TABLE face_scans ADD COLUMN tile_size INTEGER NOT NULL DEFAULT 96;
  `,
];

/** 얼굴 테이블이 생긴 스키마 버전 */
const FACES_VERSION = 3;

const backupFile = (file: string, version: number) => `${file}.v${version}.bak`;

/** 얼굴 데이터가 들어 있을 수 있는 이전 버전의 DB를 지운다. */
export function removeFaceBackups(file: string): void {
  for (let v = FACES_VERSION; v < MIGRATIONS.length; v++) rmSync(backupFile(file, v), { force: true });
}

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
    const backup = backupFile(file, current);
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
