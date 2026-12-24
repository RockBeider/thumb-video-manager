import type { FaceRef } from '@tvm/shared';
import { formatDuration } from '../../components/format.ts';

/** 인물 분석이 한 영상에서 보는 장면 수 */
const SCENES = 100;

export interface Appearance {
  startSec: number;
  endSec: number;
}

/** 이어서 나온 얼굴을 한 구간으로 묶는다. 고개를 돌리는 등으로 한두 장면이 빠져도 이어진 것으로 본다. */
export function toAppearances(faces: readonly Pick<FaceRef, 'timeSec'>[], durationSec: number | null): Appearance[] {
  const gap = Math.max(1, ((durationSec ?? 0) / SCENES) * 3.5);
  const result: Appearance[] = [];
  for (const time of faces.map(({ timeSec }) => timeSec).sort((a, b) => a - b)) {
    const last = result.at(-1);
    if (last && time - last.endSec <= gap) last.endSec = time;
    else result.push({ startSec: time, endSec: time });
  }
  return result;
}

export function appearanceLabel({ startSec, endSec }: Appearance): string {
  const [start, end] = [formatDuration(startSec), formatDuration(endSec)];
  return start === end ? start : `${start}~${end}`;
}
