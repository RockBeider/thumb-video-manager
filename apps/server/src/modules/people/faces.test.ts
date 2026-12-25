import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { Frame } from '../../core/contracts.ts';
import { alignFace, FACE_SIZE, fitTransform, type Point } from './align.ts';
import { cluster, pack } from './cluster.ts';
import { decode, isUsable, normalize, type Candidate } from './engine.ts';
import { averageLinkage, type LinkageInput } from './linkage.ts';
import { loadModel, readModel } from './models.ts';

const TEMPLATE: Point[] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];
const never = new AbortController().signal;
const input = (vectors: number[][], extra: Partial<LinkageInput> = {}): LinkageInput => ({
  vectors: pack(vectors.map((vector) => normalize(vector))),
  weights: vectors.map(() => 1),
  fixed: 0,
  blocked: [],
  threshold: 0.6,
  ...extra,
});

test('정렬 변환은 돌아가고 커진 얼굴의 위치를 되찾는다', () => {
  const [cos, sin] = [Math.cos(0.4) * 2.5, Math.sin(0.4) * 2.5];
  const move = ([x, y]: Point): Point => [cos * x - sin * y + 300, sin * x + cos * y + 120];
  const { scale, map } = fitTransform(TEMPLATE.map(move));
  assert.ok(Math.abs(scale - 2.5) < 1e-6);
  const [actual, expected] = [map(10, 100), move([10, 100])];
  assert.ok(Math.hypot(actual[0] - expected[0], actual[1] - expected[1]) < 1e-6);
});

test('정렬한 얼굴은 RGB 평면 순서이고 화면 밖은 검다', () => {
  const frame: Frame = { timeSec: 0, width: FACE_SIZE, height: FACE_SIZE, data: Buffer.alloc(FACE_SIZE ** 2 * 3) };
  for (let i = 0; i < frame.data.length; i += 3) frame.data.set([200, 100, 50], i);
  const count = FACE_SIZE ** 2;
  const center = 56 * FACE_SIZE + 56;
  const aligned = alignFace(frame, TEMPLATE);
  assert.deepEqual([0, 1, 2].map((plane) => Math.round(aligned[plane * count + center]!)), [200, 100, 50]);
  const outside = alignFace(frame, TEMPLATE.map(([x, y]): Point => [x - 1000, y]));
  assert.ok(outside.every((value) => value === 0));
});

test('탐지 출력을 장면 좌표로 바꾸고 겹친 얼굴은 하나만 남긴다', () => {
  const outputs = Object.fromEntries(
    [8, 16, 32].flatMap((stride) => {
      const cells = (640 / stride) ** 2;
      return [['cls', 1], ['obj', 1], ['bbox', 4], ['kps', 10]].map(([name, size]) => [`${name}_${stride}`, { data: new Float32Array(cells * (size as number)) }]);
    }),
  );
  // 16픽셀 격자의 (10, 5)와 바로 옆 칸에서 같은 얼굴을 찾은 상황
  for (const [cell, score] of [[5 * 40 + 10, 0.95], [5 * 40 + 11, 0.9]] as const) {
    outputs.cls_16!.data[cell] = score;
    outputs.obj_16!.data[cell] = score;
    outputs.bbox_16!.data.set([0, 0, Math.log(6), Math.log(8)], cell * 4);
  }
  const faces = decode(outputs, 0.5);
  assert.equal(faces.length, 1);
  const { x, y, width, height, landmarks } = faces[0]!;
  assert.deepEqual([x, y, width, height].map(Math.round), [224, 32, 192, 256]);
  assert.deepEqual(landmarks[0], [320, 160]);
});

test('작거나 옆으로 돌아간 얼굴은 쓰지 않는다', () => {
  const face = (nose: number, size: number): Candidate => ({ score: 0.9, x: 0, y: 0, width: size, height: size, landmarks: [[20, 30], [60, 30], [nose, 50], [25, 70], [55, 70]] });
  assert.equal(isUsable(face(40, 80)), true);
  assert.equal(isUsable(face(40, 50)), false);
  assert.equal(isUsable(face(58, 80)), false);
});

test('평균 연결은 가장 닮은 쌍부터 합치는 단순한 방식과 결과가 같다', () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5;
  for (let round = 0; round < 20; round++) {
    const centers = Array.from({ length: 6 }, () => Array.from({ length: 8 }, random));
    const vectors = Array.from({ length: 40 }, (_, i) => centers[i % 6]!.map((value) => value + random() * 0.9));
    const data = input(vectors, { threshold: 0.5, blocked: [[0, 6], [1, 7]] });
    assert.deepEqual(averageLinkage(data), naive(data));
  }
});

/** 매번 전체에서 가장 닮은 쌍을 찾는 기준 구현 */
function naive({ vectors, weights, threshold, blocked }: LinkageInput): number[][] {
  const dim = vectors.length / weights.length;
  const sim = (a: number, b: number) => {
    if (blocked.some(([x, y]) => (x === a && y === b) || (x === b && y === a))) return -Infinity;
    let sum = 0;
    for (let k = 0; k < dim; k++) sum += vectors[a * dim + k]! * vectors[b * dim + k]!;
    return sum;
  };
  const groups = weights.map((_, i) => [i]);
  for (;;) {
    let best = { value: threshold, a: -1, b: -1 };
    for (let a = 0; a < groups.length; a++) {
      for (let b = a + 1; b < groups.length; b++) {
        const pairs = groups[a]!.flatMap((x) => groups[b]!.map((y) => sim(x, y)));
        const value = pairs.reduce((sum, item) => sum + item, 0) / pairs.length;
        if (value >= best.value) best = { value, a, b };
      }
    }
    if (best.a < 0) break;
    groups[best.a]!.push(...groups.splice(best.b, 1)[0]!);
  }
  return groups.map((group) => group.sort((x, y) => x - y)).sort((a, b) => b.length - a.length || a[0]! - b[0]!);
}

test('묶지 않을 쌍은 다른 항목을 거쳐서도 묶이지 않는다', () => {
  const same = [[1, 0], [1, 0], [1, 0]];
  assert.equal(averageLinkage(input(same)).length, 1);
  assert.deepEqual(averageLinkage(input(same, { blocked: [[0, 1]] })).map((group) => group.length), [2, 1]);
  assert.equal(averageLinkage(input(same, { fixed: 2 })).length, 2);
  assert.deepEqual(averageLinkage(input([])), []);
});

test('항목이 많으면 다른 스레드에서 묶고 취소할 수 있다', async () => {
  const many = input(Array.from({ length: 900 }, (_, i) => [i % 3 === 0 ? 1 : 0, i % 3 === 1 ? 1 : 0, i % 3 === 2 ? 1 : 0]));
  assert.deepEqual((await cluster(many, never)).map((group) => group.length), [300, 300, 300]);
  const controller = new AbortController();
  const pending = cluster(many, controller.signal);
  controller.abort(new Error('취소됨'));
  await assert.rejects(pending, /취소됨/);
});

function modelDir(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'tvm-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const body = Buffer.from('model');
  const model = { name: 'model.onnx', url: 'https://example.invalid/model.onnx', sha256: createHash('sha256').update(body).digest('hex') };
  return { dir: join(root, 'models'), body, model };
}

test('모델은 한 번만 받고 손상되면 다시 받는다', async (t) => {
  const { dir, body, model } = modelDir(t);
  let calls = 0;
  const request = async () => {
    calls++;
    return new Response(body);
  };
  assert.deepEqual(await loadModel(dir, model, never, request), body);
  assert.deepEqual(await loadModel(dir, model, never, request), body);
  assert.equal(calls, 1);
  assert.deepEqual(readdirSync(dir).sort(), ['NOTICE.txt', 'model.onnx']);

  writeFileSync(join(dir, model.name), 'broken');
  await loadModel(dir, model, never, request);
  assert.equal(calls, 2);
  assert.deepEqual(readFileSync(join(dir, model.name)), body);
});

test('모델을 받지 못하거나 내용이 다르면 이유를 알리고 파일을 남기지 않는다', async (t) => {
  const { dir, model } = modelDir(t);
  await assert.rejects(loadModel(dir, model, never, async () => Promise.reject(new TypeError('fetch failed'))), /인터넷 연결을 확인/);
  await assert.rejects(loadModel(dir, model, never, async () => new Response('', { status: 503 })), /서버 응답 503/);
  await assert.rejects(loadModel(dir, model, never, async () => new Response('other')), /원본과 달라/);
  assert.throws(() => readdirSync(dir));
});

test('설치본에 넣은 모델은 내용이 맞을 때만 쓴다', async (t) => {
  const { dir, body, model } = modelDir(t);
  assert.equal(await readModel(dir, model), null);
  mkdirSync(dir);
  writeFileSync(join(dir, model.name), 'broken');
  assert.equal(await readModel(dir, model), null);
  writeFileSync(join(dir, model.name), body);
  assert.deepEqual(await readModel(dir, model), body);
});
