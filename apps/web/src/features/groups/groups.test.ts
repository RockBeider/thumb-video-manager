import assert from 'node:assert/strict';
import { test } from 'node:test';
import { folderState } from './logic.ts';

test('지정한 폴더와 그 하위 폴더를 구분한다', () => {
  const states = (selected: string[], ...paths: string[]) => paths.map((path) => folderState(selected, path));
  assert.deepEqual(states(['D:\\v\\Trip'], 'D:\\v', 'D:\\v\\trip', 'D:\\v\\trip\\2024', 'D:\\v\\trip2'), ['none', 'selected', 'inherited', 'none']);
  assert.deepEqual(states(['D:\\'], 'D:\\', 'D:\\v', 'E:\\'), ['selected', 'inherited', 'none']);
  assert.deepEqual(states([], 'D:\\v'), ['none']);
});
