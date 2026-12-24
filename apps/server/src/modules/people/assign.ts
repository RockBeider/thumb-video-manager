import type { DatabaseSync } from 'node:sqlite';
import { transaction } from '../../core/db.ts';
import { removeEmptyPeople } from '../../core/faces.ts';
import { cluster, pack } from './cluster.ts';
import type { LinkageInput } from './linkage.ts';
import type { FaceSpace } from './space.ts';
import { add, fromBlob } from './vector.ts';

/** 이만큼의 장면에 함께 나온 두 등장은 다른 사람으로 본다. 한 번은 잘못 찾은 얼굴일 수 있다. */
const MIN_SHARED_SCENES = 2;

interface Track {
  id: number;
  video: number;
  person: number | null;
  confirmed: boolean;
  masked: boolean;
}

/** 확정한 인물의 등장은 한 항목으로 미리 묶고, 나머지는 등장마다 한 항목으로 둔다. */
interface Item {
  /** 확정한 인물의 번호 */
  person: number | null;
  tracks: Track[];
}

function readTracks(db: DatabaseSync, algo: string): Track[] {
  return db
    .prepare(
      `SELECT t.id, t.video_id AS video, t.person_id AS person, COALESCE(p.confirmed, 0) AS confirmed, t.masked
       FROM face_tracks t JOIN face_scans s ON s.video_id = t.video_id AND s.algo = ?
       LEFT JOIN people p ON p.id = t.person_id ORDER BY t.id`,
    )
    .all(algo)
    .map((row) => ({ id: row.id as number, video: row.video as number, person: row.person as number | null, confirmed: row.confirmed === 1, masked: row.masked === 1 }));
}

const fingerprint = (tracks: readonly Track[]) => tracks.map(({ id, person, confirmed }) => `${id}:${person}:${confirmed}`).join();

/** 마스크를 쓴 등장만 있으면 닮은 정도를 믿을 수 없어 자동으로 묶지 않는다. alone은 그런 등장의 묶음이다. */
function toItems(tracks: readonly Track[]): { items: Item[]; fixed: number; alone: Item[] } {
  const confirmed = Map.groupBy(tracks.filter((track) => track.confirmed), (track) => track.person!);
  const people = [...confirmed].map(([person, list]): Item => ({ person, tracks: list }));
  const rest = tracks.filter((track) => !track.confirmed).map((track): Item => ({ person: null, tracks: [track] }));
  const comparable = ({ tracks }: Item) => tracks.some(({ masked }) => !masked);
  const fixed = people.filter(comparable);
  return { items: [...fixed, ...rest.filter(comparable)], fixed: fixed.length, alone: [...people, ...rest].filter((item) => !comparable(item)) };
}

/** 여러 장면에 함께 나온 등장끼리의 쌍 */
export function sharedScenePairs(db: DatabaseSync): [number, number][] {
  const scenes = new Map<string, Set<number>>();
  for (const { video, time, track } of db
    .prepare('SELECT video_id AS video, time_sec AS time, track_id AS track FROM faces WHERE track_id IS NOT NULL AND excluded = 0')
    .iterate() as Iterable<Record<string, unknown>>) {
    const key = `${video}:${time}`;
    const tracks = scenes.get(key);
    if (tracks) tracks.add(track as number);
    else scenes.set(key, new Set([track as number]));
  }
  const counts = new Map<string, { pair: [number, number]; count: number }>();
  for (const tracks of scenes.values()) {
    const ids = [...tracks].sort((a, b) => a - b);
    for (const [i, a] of ids.entries()) {
      for (const b of ids.slice(i + 1)) {
        const entry = counts.get(`${a}:${b}`);
        if (entry) entry.count++;
        else counts.set(`${a}:${b}`, { pair: [a, b], count: 1 });
      }
    }
  }
  return [...counts.values()].filter(({ count }) => count >= MIN_SHARED_SCENES).map(({ pair }) => pair);
}

function toInput(db: DatabaseSync, items: readonly Item[], fixed: number, { project, trust, samePerson }: FaceSpace): LinkageInput {
  const vectors = new Map(
    db
      .prepare('SELECT id, centroid, face_count FROM face_tracks WHERE masked = 0')
      .all()
      .map((row) => {
        const weight = trust(row.face_count as number);
        return [row.id as number, project(fromBlob(row.centroid), false).map((value) => value * weight)] as const;
      }),
  );
  const compared = items.map(({ tracks }) => tracks.flatMap(({ id }) => vectors.get(id) ?? []));
  const itemOf = new Map(items.flatMap(({ tracks }, i) => tracks.map(({ id }) => [id, i] as const)));
  const blocked = sharedScenePairs(db).flatMap(([a, b]): [number, number][] => {
    const [i, j] = [itemOf.get(a), itemOf.get(b)];
    return i === undefined || j === undefined || i === j ? [] : [[i, j]];
  });
  return {
    vectors: pack(compared.map(add)),
    weights: compared.map((list) => list.length),
    fixed,
    blocked,
    threshold: samePerson,
  };
}

/** 화면의 주소와 목록이 덜 바뀌도록, 새 묶음에 가장 많이 들어온 이전 인물의 번호를 다시 쓴다. */
function reusePerson(tracks: readonly Track[], used: ReadonlySet<number>): number | undefined {
  const votes = Map.groupBy(tracks.filter(({ person }) => person !== null && !used.has(person)), ({ person }) => person!);
  return [...votes].sort(([a, x], [b, y]) => y.length - x.length || a - b)[0]?.[0];
}

function apply(db: DatabaseSync, items: readonly Item[], groups: readonly number[][]): void {
  const insert = db.prepare('INSERT INTO people (created_at) VALUES (?)');
  const update = db.prepare('UPDATE face_tracks SET person_id = ? WHERE id = ?');
  const used = new Set(items.flatMap(({ person }) => person ?? []));
  for (const group of groups) {
    const tracks = group.flatMap((i) => items[i]!.tracks);
    const person =
      group.map((i) => items[i]!.person).find((id) => id !== null) ?? reusePerson(tracks, used) ?? Number(insert.run(Date.now()).lastInsertRowid);
    used.add(person);
    for (const track of tracks) if (track.person !== person) update.run(person, track.id);
  }
  removeEmptyPeople(db);
}

/** 등장을 인물로 묶는다. 사용자가 확정한 인물은 서로 합치지 않고 새 등장만 더한다. */
export async function assignPeople(db: DatabaseSync, algo: string, space: FaceSpace, signal: AbortSignal): Promise<void> {
  for (;;) {
    const tracks = readTracks(db, algo);
    const { items, fixed, alone } = toItems(tracks);
    const groups = await cluster(toInput(db, items, fixed, space), signal);
    const applied = transaction(db, () => {
      // 묶는 동안 사용자가 인물을 고쳤으면 그 내용을 반영해 다시 묶는다.
      if (fingerprint(readTracks(db, algo)) !== fingerprint(tracks)) return false;
      apply(db, [...items, ...alone], [...groups, ...alone.map((_, i) => [items.length + i])]);
      return true;
    });
    if (applied) return;
  }
}
