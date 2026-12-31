import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import type { SpriteInfo } from '@tvm/shared';
import type { CoreDeps, Frame } from '../../core/contracts.ts';
import { commonBorder, crop, type Area } from './black-border.ts';
import { computeFrameHash, decodeHashesToU32, encodeHashes } from './phash.ts';

const WIDTH = 16;
const HEIGHT = 9;
const LENGTH = WIDTH * HEIGHT * 3;
/** 한꺼번에 읽는 스프라이트 수 */
const CONCURRENCY = 4;

/** 한 영상의 장면마다 색 배치를 이어 놓은 값. 평균을 뺀 크기를 함께 둬서 비교할 때 다시 구하지 않는다. */
export interface SceneColors {
  pixels: Uint8Array;
  norms: Float32Array;
  /**
   * 영상 자체에 검은 테두리가 있을 때만 있다. 테두리까지 비교하면 테두리가 같은 다른 영상도 닮게 나오므로,
   * 색 배치와 해시를 모두 테두리를 뺀 화면으로 구한다.
   */
  inner: { area: Area; hi: Uint32Array; lo: Uint32Array } | null;
}

export interface SpriteRef {
  videoId: number;
  file: string;
  info: SpriteInfo;
}

/** 장면을 가로 cols개, 세로 rows개 이어 놓은 이미지에서 장면마다 색 배치 크기가 되도록 줄인다. */
const shrink = ({ width, height, data }: Frame, cols = 1, rows = 1): Promise<Buffer> =>
  sharp(data, { raw: { width, height, channels: 3 } }).resize(cols * WIDTH, rows * HEIGHT, { fit: 'fill' }).raw().toBuffer();

/** 이미지의 색 배치. 평균이 0이고 길이가 1이라 밝기나 대비가 달라도 비교할 수 있다. */
export async function colorsOf(frame: Frame): Promise<Float32Array> {
  const pixels = await shrink(frame);
  const mean = pixels.reduce((sum, value) => sum + value, 0) / LENGTH;
  const centered = Float32Array.from(pixels, (value) => value - mean);
  const length = Math.hypot(...centered) || 1;
  return centered.map((value) => value / length);
}

/** 이미지와 index번째 장면의 상관계수. query의 평균이 0이므로 장면의 평균은 빼지 않아도 된다. */
export function colorSimilarity(query: Float32Array, { pixels, norms }: SceneColors, index: number): number {
  const norm = norms[index]!;
  if (!norm) return 0;
  const start = index * LENGTH;
  let sum = 0;
  for (let i = 0; i < LENGTH; i++) sum += query[i]! * pixels[start + i]!;
  return sum / norm;
}

async function readSprite(path: string, { cols, rows, count }: SpriteInfo): Promise<SceneColors> {
  const { data, info } = await sharp(await readFile(path)).toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const sheet: Frame = { timeSec: 0, width: info.width, height: info.height, data };
  const sceneAt = (i: number, { left, top, right, bottom }: Area = { left: 0, top: 0, right: 1, bottom: 1 }) => {
    const [x, y] = [i % cols, Math.floor(i / cols)];
    return crop(sheet, { left: (x + left) / cols, top: (y + top) / rows, right: (x + right) / cols, bottom: (y + bottom) / rows });
  };
  const scenes = function* () {
    for (let i = 0; i < count; i++) yield sceneAt(i);
  };
  const area = commonBorder(scenes());
  const inner = area && Array.from({ length: count }, (_, i) => sceneAt(i, area));

  // 장면마다 따로 줄이면 수십 배 느리므로 한 장으로 이어 놓고 한꺼번에 줄인다.
  const small = await shrink(inner ? joinRows(inner) : sheet, inner ? 1 : cols, inner ? count : rows);
  const width = (inner ? 1 : cols) * WIDTH;
  const pixels = new Uint8Array(count * LENGTH);
  const norms = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const [left, top] = inner ? [0, i * HEIGHT] : [(i % cols) * WIDTH, Math.floor(i / cols) * HEIGHT];
    const scene = pixels.subarray(i * LENGTH, (i + 1) * LENGTH);
    for (let y = 0; y < HEIGHT; y++) {
      const from = ((top + y) * width + left) * 3;
      scene.set(small.subarray(from, from + WIDTH * 3), y * WIDTH * 3);
    }
    let [sum, squares] = [0, 0];
    for (const value of scene) {
      sum += value;
      squares += value * value;
    }
    norms[i] = Math.sqrt(Math.max(0, squares - (sum * sum) / LENGTH));
  }
  return { pixels, norms, inner: area && inner && { area, ...decodeHashesToU32(encodeHashes(inner.map(computeFrameHash))) } };
}

/** 크기가 같은 장면을 세로로 잇는다. */
function joinRows(frames: readonly Frame[]): Frame {
  const { width, height } = frames[0]!;
  return { timeSec: 0, width, height: height * frames.length, data: Buffer.concat(frames.map(({ data }) => data)) };
}

/** 스프라이트에서 뽑은 색 배치를 앱을 끌 때까지 메모리에 둔다. 장면이 100개인 영상 하나에 약 43KB를 쓴다. */
export function createSceneColors({ paths }: Pick<CoreDeps, 'paths'>) {
  // 스프라이트는 다시 만들 때마다 파일 이름이 바뀌므로 이름만 비교하면 된다.
  let saved = new Map<number, { file: string; colors: SceneColors }>();
  let last: Promise<unknown> = Promise.resolve();

  const load = async (sprites: readonly SpriteRef[]): Promise<Map<number, SceneColors>> => {
    const next: typeof saved = new Map();
    const missing = sprites.filter(({ videoId, file }) => {
      const entry = saved.get(videoId);
      if (entry?.file !== file) return true;
      next.set(videoId, entry);
      return false;
    });
    const worker = async () => {
      for (let sprite = missing.pop(); sprite; sprite = missing.pop()) {
        const { videoId, file, info } = sprite;
        // 읽지 못한 스프라이트는 빼고 나머지로 찾는다.
        const colors = await readSprite(join(paths.spritesDir, file), info).catch(() => null);
        if (colors) next.set(videoId, { file, colors });
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    saved = next;
    return new Map([...next].map(([id, { colors }]) => [id, colors]));
  };

  return {
    /** 처음에는 모든 스프라이트를 읽고, 그다음에는 바뀐 것만 읽는다. 겹친 요청은 차례로 처리해 같은 파일을 두 번 읽지 않는다. */
    load(sprites: readonly SpriteRef[]): Promise<Map<number, SceneColors>> {
      const result = last.then(() => load(sprites));
      last = result.catch(() => {});
      return result;
    },
  };
}

export type SceneColorStore = ReturnType<typeof createSceneColors>;
