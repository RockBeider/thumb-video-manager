import { readdir } from 'node:fs/promises';
import type { DatabaseSync } from 'node:sqlite';
import type { CoreDeps } from './contracts.ts';
import { removeImage } from './image-files.ts';

/** 영상이 지워지거나 다시 분석되어 등장과 직접 지정이 하나도 남지 않은 인물을 지운다. */
export function removeEmptyPeople(db: DatabaseSync): void {
  db.exec('DELETE FROM people WHERE id NOT IN (SELECT person_id FROM face_tracks WHERE person_id IS NOT NULL UNION SELECT person_id FROM video_people)');
}

/** 기록이 없는 얼굴 시트를 지운다. 분석 중에 다른 곳에서 부르면 막 저장한 시트를 지울 수 있다. */
export async function removeOrphanSheets({ db, paths }: Pick<CoreDeps, 'db' | 'paths'>): Promise<void> {
  const files = await readdir(paths.facesDir);
  const used = new Set(db.prepare('SELECT sheet_file FROM face_scans').all().map((row) => row.sheet_file));
  await Promise.all(files.filter((file) => !used.has(file)).map((file) => removeImage(paths.facesDir, file)));
}
