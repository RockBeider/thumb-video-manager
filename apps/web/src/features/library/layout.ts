import { formatDuration } from '../../components/format.ts';

export const PAGE_SIZE = 100;
export const GAP = 12;
/** 카드에서 썸네일 아래 글자 영역의 높이. library.css의 .card-text와 같아야 한다. */
const TEXT_HEIGHT = 52;

export interface GridLayout {
  columns: number;
  cardWidth: number;
  /** 행 사이 간격을 포함한 높이 */
  rowHeight: number;
}

/** 썸네일 크기 슬라이더의 범위. 카드의 최소 너비(px)이고, 남는 폭은 카드가 나눠 갖는다. */
export const THUMB_SIZE = { min: 140, max: 400, step: 10, initial: 210 };
/** 크기를 세 단계로 고르던 때 브라우저에 저장된 값 */
const OLD_SIZES: Record<string, number> = { small: 150, medium: 210, large: 320 };

/** 브라우저에 저장된 크기를 읽는다. 알 수 없는 값이면 기본 크기로 한다. */
export function parseThumbSize(saved: unknown): number {
  const size = typeof saved === 'string' ? OLD_SIZES[saved] : saved;
  if (typeof size !== 'number' || !Number.isFinite(size)) return THUMB_SIZE.initial;
  return Math.min(THUMB_SIZE.max, Math.max(THUMB_SIZE.min, size));
}

/** 좁은 화면에서는 같은 크기를 골라도 카드를 줄여 여러 열을 지킨다. */
export const minCardWidth = (size: number, narrow: boolean): number => (narrow ? Math.round((size * 2) / 3) : size);

export function gridLayout(width: number, size: number = THUMB_SIZE.initial): GridLayout {
  const minCard = minCardWidth(size, width < 520);
  const columns = Math.max(1, Math.floor((width + GAP) / (minCard + GAP)));
  const cardWidth = Math.max(0, (width - GAP * (columns - 1)) / columns);
  return { columns, cardWidth, rowHeight: Math.round((cardWidth * 9) / 16) + TEXT_HEIGHT + GAP };
}

/** 주어진 행들을 그리는 데 필요한 페이지 번호 */
export function pagesForRows(rows: readonly number[], columns: number, total: number): number[] {
  const pages = new Set<number>();
  for (const row of rows) {
    const first = row * columns;
    const last = Math.min(first + columns, total) - 1;
    if (last < first) continue;
    for (let page = Math.floor(first / PAGE_SIZE); page <= Math.floor(last / PAGE_SIZE); page++) pages.add(page);
  }
  return [...pages].sort((a, b) => a - b);
}

/** 격자에서 키를 눌렀을 때 옮겨 갈 위치. 이동 키가 아니면 null */
export function moveIndex(
  key: string,
  index: number,
  { columns, count, pageRows = 1 }: { columns: number; count: number; pageRows?: number },
): number | null {
  const last = count - 1;
  const down = (rows: number) => {
    const target = index + rows * columns;
    if (target <= last) return target;
    // 마지막 행이 덜 찼으면 그 행의 끝으로 가고, 이미 마지막 행이면 그대로 둔다.
    return Math.floor(index / columns) === Math.floor(last / columns) ? index : last;
  };
  const up = (rows: number) => {
    const moved = Math.min(rows, Math.floor(index / columns));
    return index - moved * columns;
  };
  if (count <= 0) return null;
  switch (key) {
    case 'ArrowLeft':
      return Math.max(0, index - 1);
    case 'ArrowRight':
      return Math.min(last, index + 1);
    case 'ArrowUp':
      return up(1);
    case 'ArrowDown':
      return down(1);
    case 'PageUp':
      return up(pageRows);
    case 'PageDown':
      return down(pageRows);
    case 'Home':
      return 0;
    case 'End':
      return last;
    default:
      return null;
  }
}

/** 후보 시각에 해당하는 장면 번호. 장면이 없으면 -1 */
export function nearestTile(timesSec: readonly number[], timeSec: number): number {
  let best = -1;
  for (const [i, time] of timesSec.entries()) {
    if (best < 0 || Math.abs(time - timeSec) < Math.abs(timesSec[best]! - timeSec)) best = i;
  }
  return best;
}

/** 장면 간격이 1초 안팎인 짧은 영상은 같은 시각이 반복되어 보이므로 소수점까지 표시한다. */
export function formatSceneTime(timeSec: number, timesSec: readonly number[]): string {
  const gap = timesSec.length > 1 ? (timesSec.at(-1)! - timesSec[0]!) / (timesSec.length - 1) : Infinity;
  if (gap >= 1.5) return formatDuration(timeSec);
  const digits = gap < 0.1 ? 2 : 1;
  const minutes = Math.floor(timeSec / 60);
  // 반올림하면 59.96초가 60.0초가 되므로 내림한다. 1e-6은 부동소수점 오차 보정이다.
  const seconds = Math.floor((timeSec - minutes * 60) * 10 ** digits + 1e-6) / 10 ** digits;
  return `${minutes}:${seconds.toFixed(digits).padStart(digits + 3, '0')}`;
}

/** ffprobe 오류에서 `[mov,mp4 @ 000001fa45752880]` 같은 내부 표기를 뺀다. */
export function readableError(error: string | null): string {
  return error?.replace(/\[[^\]]+ @ (0x)?[0-9a-f]+\]\s*/gi, '').trim() || '이유를 알 수 없습니다.';
}
