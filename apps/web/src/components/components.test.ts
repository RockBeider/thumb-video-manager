import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatBytes, formatDuration } from './format.ts';
import { hoverTiles, tileAt, tileBackground } from './sprite.ts';

const sprite = { cols: 10, rows: 2, count: 15, tileWidth: 240, tileHeight: 135, timesSec: [] };

test('시간과 용량 표시', () => {
  assert.deepEqual([formatDuration(59.6), formatDuration(3661), formatDuration(null)], ['1:00', '1:01:01', '-']);
  assert.deepEqual([formatBytes(512), formatBytes(1536), formatBytes(150 * 1024 ** 2)], ['512 B', '1.5 KB', '150 MB']);
});

test('마우스 위치를 타일로 바꾼다', () => {
  assert.deepEqual([tileAt(sprite, -1), tileAt(sprite, 0.5), tileAt(sprite, 1)], [0, 7, 14]);
  assert.deepEqual(tileBackground(sprite, 14), { backgroundSize: '1000% 200%', backgroundPosition: `${(4 / 9) * 100}% 100%` });
  assert.equal(tileBackground({ ...sprite, cols: 1, rows: 1 }, 0).backgroundPosition, '0% 0%');
});

test('미리보기 장면은 영상마다 가진 장면 수에 맞춰 고르게 고른다', () => {
  const count = (total: number, hoverAmount: number) => hoverTiles(total, { hoverAmount, hoverUnit: 'count' });
  const percent = (total: number, hoverAmount: number) => hoverTiles(total, { hoverAmount, hoverUnit: 'percent' });
  assert.deepEqual(count(100, 4), [12, 37, 62, 87]);
  assert.deepEqual(count(3, 20), [0, 1, 2], '가진 장면보다 많이 고르지 않는다');
  assert.deepEqual([percent(100, 20).length, percent(30, 20).length], [20, 6]);
  assert.deepEqual(percent(15, 100), Array.from({ length: 15 }, (_, i) => i));
  assert.deepEqual([percent(10, 1).length, percent(1, 1), count(1, 20), count(0, 20)], [2, [0], [0], []]);
});
