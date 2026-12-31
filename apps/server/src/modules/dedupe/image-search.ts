import type { ImageVideoMatch, ImageVideoResult, SpriteInfo } from '@tvm/shared';
import type { CoreDeps, Frame } from '../../core/contracts.ts';
import { HttpError } from '../../core/errors.ts';
import { requireImages } from '../../core/image-dir.ts';
import { borderOf, crop, type Area } from './black-border.ts';
import { computeFrameHash, decodeHashesToU32, HASH_ALGO, HASH_BITS, hammingDistance63 } from './phash.ts';
import { colorsOf, colorSimilarity, type SceneColorStore, type SpriteRef } from './scene-colors.ts';

/** 이 점수 이상이면 같은 장면으로 본다. */
export const SAME_SCENE = 0.88;
/** 이보다 낮으면 후보로도 보여주지 않는다. */
const MIN_SIMILAR = 0.5;
const MAX_SIMILAR = 10;
/** 이만큼 비교할 때마다 다른 요청에 응답할 틈을 준다. */
const BATCH = 200;

interface Query {
  hi: number;
  lo: number;
  colors: Float32Array;
}

async function toQuery(frame: Frame): Promise<Query | null> {
  const hash = computeFrameHash(frame);
  if (hash === 0n) return null;
  return { hi: Number(hash >> 32n), lo: Number(hash & 0xffffffffn), colors: await colorsOf(frame) };
}

interface SceneRow {
  id: number;
  times_sec: string;
  hashes: Uint8Array;
  sprite_file: string;
  sprite_info: string;
}

/** 저장된 장면 중 이미지와 닮은 장면이 있는 영상을 찾는다. 원본 영상은 읽지 않는다. */
export async function searchVideos({ db, paths, videos }: CoreDeps, store: SceneColorStore, image: Frame): Promise<ImageVideoResult> {
  // 재생 화면을 캡처하면 검은 테두리가 함께 들어가므로 뺀 화면으로도 비교한다.
  const border = borderOf(image);
  const inner = border && (await toQuery(crop(image, border)));
  const whole = await toQuery(image);
  if (!inner && !whole) throw new HttpError(422, '한 가지 색에 가까운 이미지라 영상을 찾을 수 없습니다. 다른 장면을 쓰세요.');
  await requireImages(paths);

  const rows = db
    .prepare(
      `SELECT v.id, fh.times_sec, fh.hashes, a.sprite_file, a.sprite_info
       FROM videos v JOIN frame_hashes fh ON fh.video_id = v.id JOIN video_assets a ON a.video_id = v.id
       WHERE v.status = 'ok' AND fh.algo = ? AND fh.source_size = v.size_bytes AND fh.source_mtime_ms = v.mtime_ms
         AND a.source_size = v.size_bytes AND a.source_mtime_ms = v.mtime_ms AND a.sprite_file IS NOT NULL AND a.sprite_info IS NOT NULL`,
    )
    .all(HASH_ALGO) as unknown as SceneRow[];
  const sprites = rows.map((row): SpriteRef => ({ videoId: row.id, file: row.sprite_file, info: JSON.parse(row.sprite_info) as SpriteInfo }));
  const colorsById = await store.load(sprites);

  // 테두리가 있는 영상은 이미지에서도 같은 자리를 잘라 비교한다. 이미지에 테두리가 없을 수도 있으므로 자르지 않은 것과도 비교한다.
  // 테두리 모양은 몇 가지뿐이라 한 번 구한 것을 다시 쓴다.
  const cropped = new Map<string, Query | null>();
  const cropTo = async (area: Area) => {
    const key = Object.values(area).map((value) => value.toFixed(3)).join();
    if (!cropped.has(key)) cropped.set(key, await toQuery(crop(image, area)));
    return cropped.get(key)!;
  };

  const best = new Map<number, { similarity: number; timeSec: number }>();
  let searched = 0;
  for (const [n, row] of rows.entries()) {
    if (n % BATCH === BATCH - 1) await new Promise((resolve) => setImmediate(resolve));
    const colors = colorsById.get(row.id);
    const { hi, lo } = colors?.inner ?? decodeHashesToU32(row.hashes);
    // 해시와 스프라이트는 같은 장면으로 만들므로 수가 다르면 한쪽이 잘못된 것이다.
    if (!colors || colors.norms.length !== hi.length) continue;
    searched++;
    const queries = [whole, inner, colors.inner && (await cropTo(colors.inner.area))].filter((query) => query !== null);
    let [similarity, scene] = [-1, -1];
    for (let i = 0; i < hi.length; i++) {
      if (!hi[i] && !lo[i]) continue;
      for (const query of queries) {
        const hashed = 1 - hammingDistance63(query.hi, query.lo, hi[i]!, lo[i]!) / HASH_BITS;
        const score = (hashed + colorSimilarity(query.colors, colors, i)) / 2;
        if (score > similarity) [similarity, scene] = [score, i];
      }
    }
    if (scene >= 0) best.set(row.id, { similarity: Math.min(1, similarity), timeSec: (JSON.parse(row.times_sec) as number[])[scene] ?? 0 });
  }

  const ranked = [...best].sort(([a, x], [b, y]) => y.similarity - x.similarity || a - b);
  const same = ranked.filter(([, { similarity }]) => similarity >= SAME_SCENE).map(([id]) => id);
  const duplicates = duplicatesOf(db, same).sort((a, b) => (best.get(b)?.similarity ?? -1) - (best.get(a)?.similarity ?? -1) || a - b);
  const shown = new Set([...same, ...duplicates]);
  const similar = ranked.filter(([id, { similarity }]) => !shown.has(id) && similarity >= MIN_SIMILAR).slice(0, MAX_SIMILAR).map(([id]) => id);
  const toMatches = (ids: number[], kind: ImageVideoMatch['kind']) =>
    videos.getMany(ids).map((video): ImageVideoMatch => ({ kind, video, similarity: best.get(video.id)?.similarity ?? null, timeSec: best.get(video.id)?.timeSec ?? null }));
  const { total } = db.prepare("SELECT COUNT(*) AS total FROM videos WHERE status <> 'missing'").get() as { total: number };
  return {
    matches: [...toMatches(same, 'scene'), ...toMatches(duplicates, 'duplicate'), ...toMatches(similar, 'similar')],
    searched,
    skipped: Math.max(0, total - searched),
  };
}

/** 이 영상들과 같은 중복 묶음에 있는 나머지 영상 */
function duplicatesOf(db: CoreDeps['db'], ids: readonly number[]): number[] {
  const list = JSON.stringify(ids);
  return db
    .prepare(
      `SELECT DISTINCT other.video_id AS id
       FROM duplicate_members m JOIN duplicate_members other ON other.group_id = m.group_id JOIN videos v ON v.id = other.video_id
       WHERE m.video_id IN (SELECT value FROM json_each(?)) AND other.video_id NOT IN (SELECT value FROM json_each(?)) AND v.status <> 'missing'`,
    )
    .all(list, list)
    .map((row) => row.id as number);
}
