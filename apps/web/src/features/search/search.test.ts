import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ImageMatchKind, ImageVideoResult } from '@tvm/shared';
import { imageProblem } from '../../components/image-file.ts';
import { boxStyle, percent, pickFile, searchedText, splitMatches } from './logic.ts';

const file = (name: string, type: string) => new File(['x'], name, { type });
const result = (kinds: ImageMatchKind[], skipped = 0) => ({ matches: kinds.map((kind) => ({ kind })), searched: 1200, skipped }) as ImageVideoResult;

test('여러 파일 중 이미지를 고르고, 쓸 수 없는 파일은 이유를 알린다', () => {
  const [text, png, gif] = [file('a.txt', 'text/plain'), file('b.png', 'image/png'), file('c.gif', 'image/gif')];
  assert.equal(pickFile([text, png]), png);
  assert.equal(pickFile([text]), text);
  assert.equal(pickFile([]), null);
  assert.equal(pickFile(undefined), null);
  assert.equal(imageProblem(png), null);
  assert.match(imageProblem(gif)!, /JPEG, PNG, WebP/);
  assert.match(imageProblem({ type: 'image/png', size: 20 * 1024 * 1024 + 1 })!, /20MB/);
});

test('같은 장면과 중복 묶음을 확실한 결과로, 나머지를 후보로 나눈다', () => {
  const { found, similar } = splitMatches(result(['scene', 'duplicate', 'similar']));
  assert.deepEqual([found.map(({ kind }) => kind), similar.length], [['scene', 'duplicate'], 1]);
});

test('비교한 영상 수와 비교하지 못한 영상 수를 알린다', () => {
  assert.equal(searchedText(result([])), '영상 1,200개와 비교했습니다.');
  assert.match(searchedText(result([], 3)), /3개는 미리보기가 없거나/);
  assert.equal(percent(0.876), '88%');
});

test('얼굴이 이미지 밖으로 나가도 표시는 안에 머문다', () => {
  assert.deepEqual(boxStyle({ x: -0.1, y: 0.5, width: 0.3, height: 0.8 }), { left: '0.00%', top: '50.00%', width: '20.00%', height: '50.00%' });
});
