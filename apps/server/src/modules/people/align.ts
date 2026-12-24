import type { Frame } from '../../core/contracts.ts';

export type Point = readonly [x: number, y: number];

/** SFace가 학습한 112x112 얼굴에서 화면 왼쪽 눈, 오른쪽 눈, 코, 왼쪽 입꼬리, 오른쪽 입꼬리의 위치 */
const TEMPLATE: readonly Point[] = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];
export const FACE_SIZE = 112;
const MAX_SUPERSAMPLE = 6;

const average = (points: readonly Point[], axis: 0 | 1) => points.reduce((sum, point) => sum + point[axis], 0) / points.length;

/** 기준 얼굴의 좌표를 장면의 좌표로 옮기는 닮음 변환(회전, 크기, 이동)을 최소제곱으로 구한다. */
export function fitTransform(landmarks: readonly Point[]) {
  const [tx, ty] = [average(TEMPLATE, 0), average(TEMPLATE, 1)];
  const [sx, sy] = [average(landmarks, 0), average(landmarks, 1)];
  let a = 0;
  let b = 0;
  let norm = 0;
  for (const [i, [x, y]] of TEMPLATE.entries()) {
    const [u, v] = [x - tx, y - ty];
    const [p, q] = [landmarks[i]![0] - sx, landmarks[i]![1] - sy];
    a += u * p + v * q;
    b += u * q - v * p;
    norm += u * u + v * v;
  }
  a /= norm;
  b /= norm;
  return {
    scale: Math.hypot(a, b),
    map: (x: number, y: number): Point => [a * (x - tx) - b * (y - ty) + sx, b * (x - tx) + a * (y - ty) + sy],
  };
}

/** 눈, 코, 입이 기준 위치에 오도록 얼굴을 펴서 RGB 평면 순서(CHW)의 0~255 값으로 만든다. */
export function alignFace({ width, height, data }: Frame, landmarks: readonly Point[]): Float32Array {
  const { scale, map } = fitTransform(landmarks);
  // 큰 얼굴을 줄일 때 픽셀을 건너뛰면 거칠어지므로 여러 점을 평균한다.
  const steps = Math.min(MAX_SUPERSAMPLE, Math.max(1, Math.round(scale)));
  const count = FACE_SIZE * FACE_SIZE;
  const output = new Float32Array(count * 3);
  for (let row = 0; row < FACE_SIZE; row++) {
    for (let col = 0; col < FACE_SIZE; col++) {
      let [r, g, b] = [0, 0, 0];
      const add = (x: number, y: number, weight: number) => {
        if (x < 0 || y < 0 || x >= width || y >= height) return;
        const i = (y * width + x) * 3;
        r += data[i]! * weight;
        g += data[i + 1]! * weight;
        b += data[i + 2]! * weight;
      };
      for (let j = 0; j < steps; j++) {
        for (let i = 0; i < steps; i++) {
          const [x, y] = map(col + (i + 0.5) / steps - 0.5, row + (j + 0.5) / steps - 0.5);
          const [left, top] = [Math.floor(x), Math.floor(y)];
          const [fx, fy] = [x - left, y - top];
          add(left, top, (1 - fx) * (1 - fy));
          add(left + 1, top, fx * (1 - fy));
          add(left, top + 1, (1 - fx) * fy);
          add(left + 1, top + 1, fx * fy);
        }
      }
      const at = row * FACE_SIZE + col;
      output[at] = r / steps ** 2;
      output[count + at] = g / steps ** 2;
      output[count * 2 + at] = b / steps ** 2;
    }
  }
  return output;
}
