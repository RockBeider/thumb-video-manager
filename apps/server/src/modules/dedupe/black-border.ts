import type { Frame } from '../../core/contracts.ts';

/** 테두리로 볼 줄의 평균 밝기. 압축하면 완전한 검은색이 아닐 수 있다. */
const BLACK = 16;
/** 남는 화면이 이 비율보다 작으면 테두리가 아니라 어두운 장면으로 본다. 가로 화면에 넣은 세로 영상은 폭이 0.32다. */
const MIN_CONTENT = 0.25;

/** 화면 크기에 대한 비율 0~1 */
export interface Area {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const WHOLE: Area = { left: 0, top: 0, right: 1, bottom: 1 };
const isWhole = ({ left, top, right, bottom }: Area) => left === 0 && top === 0 && right === 1 && bottom === 1;
const isTooSmall = ({ left, top, right, bottom }: Area) => right - left < MIN_CONTENT || bottom - top < MIN_CONTENT;

/** 검은 테두리를 뺀 화면. 모두 검으면 null */
function contentOf({ width, height, data }: Frame): Area | null {
  const isBlack = (start: number, step: number, count: number) => {
    let sum = 0;
    for (let i = 0; i < count; i++) {
      const at = start + i * step;
      sum += Math.max(data[at]!, data[at + 1]!, data[at + 2]!);
    }
    return sum / count < BLACK;
  };
  const row = (y: number) => isBlack(y * width * 3, 3, width);
  const column = (x: number) => isBlack(x * 3, width * 3, height);
  let [top, bottom, left, right] = [0, height, 0, width];
  while (top < bottom && row(top)) top++;
  if (top === bottom) return null;
  while (row(bottom - 1)) bottom--;
  while (left < right && column(left)) left++;
  while (right > left && column(right - 1)) right--;
  if (left === right) return null;
  return { left: left / width, top: top / height, right: right / width, bottom: bottom / height };
}

/** 이미지에서 검은 테두리를 뺀 화면. 뺄 것이 없으면 null */
export function borderOf(frame: Frame): Area | null {
  const area = contentOf(frame);
  return !area || isWhole(area) || isTooSmall(area) ? null : area;
}

/** 모든 장면에 똑같이 있는 테두리를 뺀 화면. 한 장면에서라도 밝은 곳은 화면으로 본다. 테두리가 없으면 null */
export function commonBorder(scenes: Iterable<Frame>): Area | null {
  let common: Area | null = null;
  for (const scene of scenes) {
    const area = contentOf(scene);
    if (!area) continue;
    common = common
      ? { left: Math.min(common.left, area.left), top: Math.min(common.top, area.top), right: Math.max(common.right, area.right), bottom: Math.max(common.bottom, area.bottom) }
      : area;
    if (isWhole(common)) return null;
  }
  return !common || isTooSmall(common) ? null : common;
}

export function crop({ timeSec, width, height, data }: Frame, { left, top, right, bottom }: Area = WHOLE): Frame {
  const [x, y] = [Math.round(left * width), Math.round(top * height)];
  // 같은 비율로 자른 장면끼리 크기가 달라지지 않도록 위치와 크기를 따로 반올림한다.
  const w = Math.min(width - x, Math.max(1, Math.round((right - left) * width)));
  const h = Math.min(height - y, Math.max(1, Math.round((bottom - top) * height)));
  const cropped = Buffer.allocUnsafe(w * h * 3);
  for (let i = 0; i < h; i++) {
    const from = ((y + i) * width + x) * 3;
    data.copy(cropped, i * w * 3, from, from + w * 3);
  }
  return { timeSec, width: w, height: h, data: cropped };
}
