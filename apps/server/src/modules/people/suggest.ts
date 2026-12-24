import type { DatabaseSync } from 'node:sqlite';
import type { SuggestionKind } from '@tvm/shared';
import { sharedScenePairs } from './assign.ts';
import { type FaceSpace, readSpace } from './space.ts';
import { add, dot, fromBlob } from './vector.ts';

export interface SimilarPair {
  a: number;
  b: number;
  similarity: number;
}

/**
 * 제안할 최소 유사도. 자동으로 묶는 기준보다 조금 낮은 쌍까지 보여준다.
 * 마스크를 쓴 얼굴끼리는 다른 사람도 닮게 나오므로 낮추지 않는다.
 */
const minSimilarity = ({ samePerson }: FaceSpace): Record<SuggestionKind, number> => ({ bare: samePerson - 0.07, masked: samePerson });

const pairKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);

/** 같은 사람일 수 있는 인물 쌍을 많이 닮은 순으로 찾는다. */
export function findSimilarPeople(db: DatabaseSync, algo: string): Record<SuggestionKind, SimilarPair[]> {
  const space = readSpace(db, algo);
  const rows = db
    .prepare(
      `SELECT t.id, t.person_id AS person, t.centroid, t.masked, t.face_count AS faces
       FROM face_tracks t JOIN face_scans s ON s.video_id = t.video_id AND s.algo = ? WHERE t.person_id IS NOT NULL ORDER BY t.id`,
    )
    .all(algo)
    .map((row) => ({ id: row.id as number, person: row.person as number, centroid: row.centroid, masked: row.masked === 1, faces: row.faces as number }));

  const people = [...Map.groupBy(rows, ({ person }) => person)].map(([id, tracks]) => {
    // 자동으로 묶을 때처럼, 마스크를 벗은 등장이 있으면 그것만으로 비교한다.
    const bare = tracks.filter(({ masked }) => !masked);
    const used = bare.length ? bare : tracks;
    const vectors = used.map(({ centroid, masked, faces }) => {
      const trust = space.trust(faces);
      return space.project(fromBlob(centroid), masked).map((value) => value * trust);
    });
    return { id, masked: !bare.length, mean: add(vectors).map((value) => value / vectors.length) };
  });

  const personOf = new Map(rows.map(({ id, person }) => [id, person]));
  const hidden = new Set([
    ...sharedScenePairs(db).flatMap(([a, b]) => {
      const [x, y] = [personOf.get(a), personOf.get(b)];
      return x === undefined || y === undefined ? [] : [pairKey(x, y)];
    }),
    ...db.prepare('SELECT person_a AS a, person_b AS b FROM people_distinct').all().map((row) => pairKey(row.a as number, row.b as number)),
  ]);

  const min = minSimilarity(space);
  const result: Record<SuggestionKind, SimilarPair[]> = { bare: [], masked: [] };
  for (const [i, a] of people.entries()) {
    for (let j = i + 1; j < people.length; j++) {
      const b = people[j]!;
      const kind = a.masked && b.masked ? 'masked' : 'bare';
      const similarity = dot(a.mean, b.mean);
      if (similarity >= min[kind] && !hidden.has(pairKey(a.id, b.id))) result[kind].push({ a: a.id, b: b.id, similarity });
    }
  }
  for (const pairs of Object.values(result)) pairs.sort((x, y) => y.similarity - x.similarity || x.a - y.a || x.b - y.b);
  return result;
}
