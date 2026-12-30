// 인물 분석 결과를 눈으로 확인할 HTML 하나로 만든다. DB는 읽기 전용으로 연다.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { FACE_SHEET } from '@tvm/shared';
import { defaultDataDir } from '../../apps/server/src/core/paths.ts';
import { sharedScenePairs } from '../../apps/server/src/modules/people/assign.ts';
import { readSpace } from '../../apps/server/src/modules/people/space.ts';
import { add, dot, fromBlob } from '../../apps/server/src/modules/people/vector.ts';

const FACES_PER_TRACK = 8;
const MAX_SUGGESTIONS = 30;
const REPO = resolve(import.meta.dirname, '../..');

const output = resolve(process.argv[2] ?? '');
if (!process.argv[2]?.endsWith('.html')) {
  console.error('사용법: node tests/e2e/people-report.ts <저장할 파일.html> [볼 인물 번호, 예: 3,14]\n보고서에는 얼굴이 들어가므로 저장소 밖의 새 파일만 지정할 수 있다.');
  process.exit(1);
}
if (!relative(REPO, output).startsWith('..') && !/^[a-z]:/i.test(relative(REPO, output))) throw new Error('저장소 밖의 경로를 지정하세요.');
if (existsSync(output)) throw new Error('이미 있는 파일입니다. 다른 이름을 지정하세요.');

const only = process.argv[3] ? new Set(process.argv[3].split(',').map(Number)) : null;
const dataDir = defaultDataDir();
const db = new DatabaseSync(join(dataDir, 'library.sqlite'), { readOnly: true });
const { algo } = db.prepare('SELECT algo FROM face_scans ORDER BY scanned_at DESC LIMIT 1').get() as { algo: string };
const { project } = readSpace(db, algo);
const escape = (text: string) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
const clock = (sec: number) => [Math.floor(sec / 3600), Math.floor(sec / 60) % 60, Math.floor(sec) % 60].map((n) => String(n).padStart(2, '0')).join(':');

const tracks = db
  .prepare(
    `SELECT t.id, t.person_id AS person, t.video_id AS video, t.centroid, t.masked, v.file_name AS name, s.sheet_file AS sheet, s.tile_size AS tileSize
     FROM face_tracks t JOIN videos v ON v.id = t.video_id JOIN face_scans s ON s.video_id = t.video_id
     WHERE t.person_id IS NOT NULL ORDER BY v.path, t.id`,
  )
  .all()
  .map((row) => ({ ...(row as { id: number; person: number; video: number; name: string; sheet: string; tileSize: number; masked: number }), centroid: project(fromBlob(row.centroid), row.masked === 1) }));
const facesOf = db.prepare('SELECT tile, time_sec AS time FROM faces WHERE track_id = ? AND excluded = 0 ORDER BY time_sec');

/** 등장마다 시간순으로 고르게 고른 얼굴을 한 줄로 이어 붙인다. */
async function strip(track: (typeof tracks)[number]) {
  const all = facesOf.all(track.id) as { tile: number; time: number }[];
  const count = Math.min(FACES_PER_TRACK, all.length);
  const picked = Array.from({ length: count }, (_, i) => all[Math.floor(((i + 0.5) * all.length) / count)]!);
  const { cols } = FACE_SHEET;
  const { tileSize } = track;
  const sheet = readFileSync(join(dataDir, 'faces', track.sheet));
  const composite = await Promise.all(
    picked.map(async ({ tile }, i) => ({
      input: await sharp(sheet).extract({ left: (tile % cols) * tileSize, top: Math.floor(tile / cols) * tileSize, width: tileSize, height: tileSize }).toBuffer(),
      left: i * tileSize,
      top: 0,
    })),
  );
  const image = await sharp({ create: { width: count * tileSize, height: tileSize, channels: 3, background: '#000' } }).composite(composite).jpeg({ quality: 75 }).toBuffer();
  return `<figure><figcaption>${escape(track.name)} <small>${track.masked ? '마스크, ' : ''}얼굴 ${all.length}개, ${picked.map(({ time }) => clock(time)).join(' ')}</small></figcaption><img src="data:image/jpeg;base64,${image.toString('base64')}" loading="lazy"></figure>`;
}

const people = [...Map.groupBy(tracks, (track) => track.person)]
  .map(([id, list]) => {
    const sum = add(list.map((track) => track.centroid));
    // 등장끼리의 평균 유사도. 낮을수록 다른 사람이 섞였을 가능성이 크다.
    const cohesion = list.length > 1 ? (dot(sum, sum) - list.length) / (list.length * (list.length - 1)) : 1;
    return { id, tracks: list, videos: new Set(list.map((track) => track.video)).size, sum, cohesion };
  })
  .filter(({ id }) => !only || only.has(id))
  .sort((a, b) => a.cohesion - b.cohesion || a.id - b.id);

const personOf = new Map(tracks.map((track) => [track.id, track.person]));
const together = new Set(sharedScenePairs(db).map(([a, b]) => [personOf.get(a)!, personOf.get(b)!].sort((x, y) => x - y).join('-')));
const suggestions = people
  .flatMap((a, i) => people.slice(i + 1).map((b) => ({ a, b, similarity: dot(a.sum, b.sum) / (a.tracks.length * b.tracks.length) })))
  .filter(({ a, b }) => !together.has([a.id, b.id].sort((x, y) => x - y).join('-')))
  .sort((x, y) => y.similarity - x.similarity)
  .slice(0, MAX_SUGGESTIONS);

const strips = new Map<number, string>();
for (const track of tracks) strips.set(track.id, await strip(track));
const count = (sql: string) => Object.values(db.prepare(sql).get()!)[0] as number;
const summary = {
  '분석한 영상': count('SELECT COUNT(*) FROM face_scans'),
  '인물이 있는 영상': new Set(tracks.map((track) => track.video)).size,
  '제외한 영상': count('SELECT COUNT(*) FROM face_excluded_videos'),
  얼굴: count('SELECT COUNT(*) FROM faces'),
  인물: people.length,
  '마스크 때문에 자동으로 묶지 않은 등장': tracks.filter(({ masked }) => masked).length,
  '영상이 둘 이상인 인물': people.filter(({ videos }) => videos > 1).length,
  '합치기 제안': suggestions.length,
};
const best = (person: (typeof people)[number]) => strips.get(person.tracks[0]!.id)!;
writeFileSync(
  output,
  `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>인물 분석 결과</title>
<style>body{font:15px/1.5 system-ui;margin:24px;max-width:1200px;color-scheme:light dark}section{border-top:2px solid #888;padding:8px 0}h3{margin:6px 0}figure{margin:6px 0}figcaption{overflow-wrap:anywhere}small{opacity:.7}img{max-width:100%;display:block}.pair{display:grid;grid-template-columns:1fr 1fr;gap:16px}</style>
<h1>인물 분석 결과</h1><ul>${Object.entries(summary).map(([name, value]) => `<li>${name}: ${value}</li>`).join('')}</ul>
<p>1번은 다른 사람이 섞였을 가능성이 큰 묶음부터 나옵니다. 위에서부터 보다가 정상인 묶음이 이어지면 그만 보셔도 됩니다. 2번은 같은 사람일 가능성이 큰 쌍부터 나옵니다.</p>
<h2>1. 영상이 둘 이상인 인물</h2>${people.filter(({ videos }) => videos > 1).map((person) => `<section><h3>인물 ${person.id} (영상 ${person.videos}개, 닮은 정도 ${person.cohesion.toFixed(2)})</h3>${person.tracks.map(({ id }) => strips.get(id)).join('')}</section>`).join('')}
<h2>2. 합치기 제안</h2>${suggestions.map(({ a, b, similarity }) => `<section><h3>인물 ${a.id} - 인물 ${b.id} (유사도 ${similarity.toFixed(2)})</h3><div class="pair"><div>${best(a)}</div><div>${best(b)}</div></div></section>`).join('')}
<h2>3. 영상이 하나인 인물</h2>${people.filter(({ videos }) => videos === 1).map((person) => `<section><h3>인물 ${person.id}</h3>${person.tracks.map(({ id }) => strips.get(id)).join('')}</section>`).join('')}</html>`,
);
db.close();
console.log(Object.entries(summary).map(([name, value]) => `${name} ${value}`).join(', '));
console.log(`보고서: ${output}`);
