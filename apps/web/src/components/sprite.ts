import type { Settings, SpriteInfo } from '@tvm/shared';

/** 가로 위치 비율(0~1)에 해당하는 타일 번호 */
export function tileAt(sprite: Pick<SpriteInfo, 'count'>, ratio: number): number {
  return Math.min(sprite.count - 1, Math.max(0, Math.floor(ratio * sprite.count)));
}

/** 미리보기로 보여줄 타일 번호. 영상마다 가진 장면 수에 맞춰 전체에서 고르게 고르고, 넘길 수 있도록 두 장 이상 남긴다. */
export function hoverTiles(count: number, { hoverAmount, hoverUnit }: Pick<Settings, 'hoverAmount' | 'hoverUnit'>): number[] {
  const wanted = hoverUnit === 'percent' ? Math.round((count * hoverAmount) / 100) : hoverAmount;
  const shown = Math.min(count, Math.max(2, wanted));
  return Array.from({ length: shown }, (_, i) => Math.floor(((i + 0.5) * count) / shown));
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
