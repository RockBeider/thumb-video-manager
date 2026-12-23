import type { SpriteInfo } from '@tvm/shared';

/** 가로 위치 비율(0~1)에 해당하는 타일 번호 */
export function tileAt(sprite: SpriteInfo, ratio: number): number {
  return Math.min(sprite.count - 1, Math.max(0, Math.floor(ratio * sprite.count)));
}

/** 타일 하나가 요소를 꽉 채우도록 하는 배경 크기와 위치(%) */
export function tileBackground(sprite: SpriteInfo, index: number): { backgroundSize: string; backgroundPosition: string } {
  const col = index % sprite.cols;
  const row = Math.floor(index / sprite.cols);
  const percent = (i: number, n: number) => (n > 1 ? (i / (n - 1)) * 100 : 0);
  return {
    backgroundSize: `${sprite.cols * 100}% ${sprite.rows * 100}%`,
    backgroundPosition: `${percent(col, sprite.cols)}% ${percent(row, sprite.rows)}%`,
  };
}
