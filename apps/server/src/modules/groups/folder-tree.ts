import type { DatabaseSync } from 'node:sqlite';
import { basename, dirname, sep } from 'node:path';
import type { FolderNode } from '@tvm/shared';

/** 디스크를 읽지 않고 스캔 기록으로 만든다. 연결이 끊긴 드라이브의 폴더도 볼 수 있다. */
export function folderTree(db: DatabaseSync): FolderNode[] {
  const roots = db.prepare('SELECT id, path FROM folders').all() as { id: number; path: string }[];
  const videos = db.prepare("SELECT path FROM videos WHERE folder_id = ? AND status <> 'missing'");
  const order = (path: string) => path.toLowerCase().replaceAll(sep, '\0');

  return roots
    .sort((a, b) => (order(a.path) < order(b.path) ? -1 : 1))
    .flatMap((root) => {
      const nodes = new Map<string, FolderNode>([
        [root.path.toLowerCase(), { path: root.path, name: root.path, depth: 0, videoCount: 0 }],
      ]);
      for (const row of videos.all(root.id)) {
        for (let dir = dirname(row.path as string); dir.length > root.path.length; dir = dirname(dir)) {
          const key = dir.toLowerCase();
          const node = nodes.get(key) ?? { path: dir, name: basename(dir), depth: 0, videoCount: 0 };
          node.videoCount++;
          nodes.set(key, node);
        }
        nodes.get(root.path.toLowerCase())!.videoCount++;
      }
      // 상위 폴더의 깊이가 먼저 정해져야 하므로 정렬한 순서대로 계산한다.
      const sorted = [...nodes.values()].sort((a, b) => (order(a.path) < order(b.path) ? -1 : 1));
      for (const node of sorted.slice(1)) node.depth = nodes.get(dirname(node.path).toLowerCase())!.depth + 1;
      return sorted;
    });
}
