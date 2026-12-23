import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatBytes, formatDuration } from './format.ts';
import { tileAt, tileBackground } from './sprite.ts';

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
