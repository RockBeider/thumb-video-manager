import { join } from 'node:path';
import { FACE_SHEET } from '@tvm/shared';
import type { DetectedFace, FaceEngine, Frame } from '../../apps/server/src/core/contracts.ts';
import { ENCODE, type Server } from './fixtures.ts';

// 실제 얼굴을 쓰지 않도록 색으로 사람을 나타낸다. 화면 왼쪽 절반과 오른쪽 절반이 각각 한 사람이고 검은색은 아무도 없는 것이다.

/** 자주색과 빨간색은 자동으로 묶일 만큼은 아니지만 제안할 만큼 닮았다. */
export const PEOPLE = {
  red: { rgb: [220, 30, 30], vector: [1, 0, 0, 0] },
  purple: { rgb: [150, 30, 170], vector: [0.57, Math.sqrt(1 - 0.57 ** 2), 0, 0] },
  green: { rgb: [30, 170, 60], vector: [0, 0, 1, 0] },
  blue: { rgb: [40, 70, 220], vector: [0, 0, 0, 1] },
} as const;
export type Color = keyof typeof PEOPLE;

export interface Side {
  color: Color;
  /** 이 시각부터 나온다. */
  from?: number;
  /** 아래쪽에 흰 띠를 그려 마스크를 나타낸다. */
  masked?: boolean;
}

const hex = (color: Color) => `0x${PEOPLE[color].rgb.map((value) => value.toString(16).padStart(2, '0')).join('')}`;

/** 초당 10장면이라 10초이면 인물 분석이 보는 장면 100개가 모두 다른 장면이다. */
export async function makePeopleVideo(server: Server, name: string, sides: (Side | null)[], seconds = 10): Promise<void> {
  const boxes = sides.flatMap((side, i) => {
    if (!side) return [];
    const enable = `enable='gte(t,${side.from ?? 0})'`;
    const x = i * 320;
    return [
      `drawbox=x=${x}:y=0:w=320:h=360:c=${hex(side.color)}:t=fill:${enable}`,
      ...(side.masked ? [`drawbox=x=${x}:y=270:w=320:h=90:c=white:t=fill:${enable}`] : []),
    ];
  });
  await server.ffmpeg('-f', 'lavfi', '-i', `color=black:s=640x360:r=10:d=${seconds}`, '-vf', boxes.join(',') || 'null', ...ENCODE, join(server.videosDir, name));
}

function pixel({ width, height, data }: Frame, x: number, y: number): number[] {
  const at = (Math.floor(y * height) * width + Math.floor(x * width)) * 3;
  return [...data.subarray(at, at + 3)];
}

const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((value, i) => value - b[i]!));

export const fakeFaces: FaceEngine = {
  algo: 'fake-colors/1',
  async prepare() {},
  async detect(frame) {
    return [0, 0.5].flatMap((left): DetectedFace[] => {
      const rgb = pixel(frame, left + 0.25, 0.4);
      const person = Object.values(PEOPLE).find((item) => distance(item.rgb, rgb) < 40);
      if (!person) return [];
      const embedding = new Float32Array(128);
      embedding.set(person.vector);
      return [{
        box: { x: left, y: 0, width: 0.5, height: 1 },
        score: 0.9,
        mask: pixel(frame, left + 0.25, 0.9).every((value) => value > 200) ? 0.9 : 0.1,
        embedding,
        tile: Buffer.from(Array.from({ length: FACE_SHEET.tileSize ** 2 }, () => rgb).flat()),
      }];
    });
  },
};
