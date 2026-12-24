import { sep } from 'node:path';
import type { GroupFilter } from '@tvm/shared';

// 그룹 소속은 저장하지 않고 조회할 때 계산한다. 스캔으로 추가되거나 옮겨진 영상도 바로 반영된다.
// 아래 조건식에서 g는 video_groups, v는 videos의 별칭이다.

const SEP = sep.replaceAll("'", "''");
/** 드라이브 루트(D:\)처럼 이미 구분자로 끝나는 경로도 있다. */
const PREFIX = `rtrim(gf.path, '${SEP}') || '${SEP}'`;

const UNDER_FOLDER = `EXISTS (
  SELECT 1 FROM group_folders gf
  WHERE gf.group_id = g.id AND substr(v.path, 1, length(${PREFIX})) = ${PREFIX} COLLATE NOCASE)`;

const assigned = (excluded: 0 | 1) => `EXISTS (
  SELECT 1 FROM group_videos gv WHERE gv.group_id = g.id AND gv.video_id = v.id AND gv.excluded = ${excluded})`;

/** VideoGroupState 값을 만든다. */
export const GROUP_STATE = `CASE
  WHEN ${assigned(0)} THEN 'video'
  WHEN NOT ${UNDER_FOLDER} THEN 'none'
  WHEN ${assigned(1)} THEN 'excluded'
  ELSE 'folder' END`;

const IN_GROUP = `${GROUP_STATE} IN ('video', 'folder')`;

interface Filter {
  sql: string;
  params: number[];
}

/** 영상 조회의 WHERE에 붙인다. 없는 그룹이면 아무것도 고르지 않는다. */
export function groupFilter(group: GroupFilter): Filter {
  if (group === 'none') return { sql: `NOT EXISTS (SELECT 1 FROM video_groups g WHERE ${IN_GROUP})`, params: [] };
  return { sql: `EXISTS (SELECT 1 FROM video_groups g WHERE g.id = ? AND ${IN_GROUP})`, params: [group] };
}

export function excludedFilter(groupId: number): Filter {
  return { sql: `EXISTS (SELECT 1 FROM video_groups g WHERE g.id = ? AND ${GROUP_STATE} = 'excluded')`, params: [groupId] };
}

export const groupIdSchema = { anyOf: [{ type: 'integer' }, { const: 'none' }] } as const;
