import type { ImageFace, ImagePeopleResult, ImagePersonMatch } from '@tvm/shared';
import type { AppDeps, Frame } from '../../core/contracts.ts';
import { listPeople } from './service.ts';
import { isMasked, readSpace } from './space.ts';
import { dot, fromBlob } from './vector.ts';

const MAX_MATCHES = 5;
/** 얼굴 한 장은 여러 얼굴의 평균보다 흔들리므로 자동으로 묶는 기준보다 높여야 같은 사람으로 볼 만하다. */
const LIKELY_MARGIN = 0.08;
/** 후보는 자동으로 묶는 기준보다 조금 낮은 것까지 보여준다. */
const CANDIDATE_MARGIN = 0.07;

/** 이미지에서 찾은 얼굴마다 닮은 인물을 고른다. 이미지와 특징값은 저장하지 않는다. */
export async function searchPeople({ db, faces: engine }: Pick<AppDeps, 'db' | 'faces'>, image: Frame, signal: AbortSignal): Promise<ImagePeopleResult> {
  await engine.prepare({ signal, onMessage: () => {} });
  signal.throwIfAborted();
  const found = (await engine.detect(image)).sort((a, b) => a.box.x - b.box.x);
  const rows = db
    .prepare(
      `SELECT t.person_id AS person, t.centroid, t.masked FROM face_tracks t
       JOIN face_scans s ON s.video_id = t.video_id AND s.algo = ? WHERE t.person_id IS NOT NULL`,
    )
    .all(engine.algo);
  if (!found.length || !rows.length) {
    return { faces: found.map((face) => ({ box: face.box, masked: isMasked(face), matches: [] })), hasPeople: rows.length > 0 };
  }

  const space = readSpace(db, engine.algo);
  const tracks = rows.map((row) => ({ person: row.person as number, vector: space.project(fromBlob(row.centroid), row.masked === 1) }));
  const ranked = found.map((face) => {
    const vector = space.project(face.embedding, isMasked(face));
    const best = new Map<number, number>();
    for (const track of tracks) {
      const similarity = dot(vector, track.vector);
      if (similarity > (best.get(track.person) ?? -1)) best.set(track.person, similarity);
    }
    return [...best]
      .filter(([, similarity]) => similarity >= space.samePerson - CANDIDATE_MARGIN)
      .sort(([a, x], [b, y]) => y - x || a - b)
      .slice(0, MAX_MATCHES);
  });
  const people = new Map(listPeople({ db }, [...new Set(ranked.flatMap((matches) => matches.map(([id]) => id)))]).map((person) => [person.id, person]));
  return {
    hasPeople: true,
    faces: found.map((face, i): ImageFace => {
      const masked = isMasked(face);
      return {
        box: face.box,
        masked,
        matches: ranked[i]!.flatMap(([id, similarity]): ImagePersonMatch[] => {
          // 얼굴을 모두 뺀 인물은 목록에 없다.
          const person = people.get(id);
          return person ? [{ person, similarity: Math.min(1, similarity), likely: !masked && similarity >= space.samePerson + LIKELY_MARGIN }] : [];
        }),
      };
    }),
  };
}
