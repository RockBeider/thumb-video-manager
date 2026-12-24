import type { Video } from '@tvm/shared';

/**
 * 각 구간의 중간 시각. 짧은 영상에서 같은 장면이 반복되지 않도록 실제 프레임 수를 넘지 않는다.
 * 추출은 지정한 시각 이후의 첫 장면을 고르므로, 마지막 프레임보다 늦은 시각은 그 프레임으로 당긴다.
 */
export function sampleTimes({ durationSec, fps }: Pick<Video, 'durationSec' | 'fps'>, frameCount: number): number[] {
  if (!durationSec) return [0];
  const available = fps ? Math.max(1, Math.floor(durationSec * fps)) : Infinity;
  const count = Math.min(frameCount, available);
  const lastFrame = fps ? (available - 1) / fps : durationSec;
  const timeOf = (i: number) => (fps && count === available ? i / fps : Math.min(((i + 0.5) * durationSec) / count, lastFrame));
  // 반올림하면 해당 프레임을 지나칠 수 있어 내림한다. 1e-6은 부동소수점 오차 보정이다.
  return Array.from({ length: count }, (_, i) => Math.floor(timeOf(i) * 1000 + 1e-6) / 1000);
}
