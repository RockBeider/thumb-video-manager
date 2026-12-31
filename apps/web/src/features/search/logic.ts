import type { ImageFace, ImageVideoMatch, ImageVideoResult } from '@tvm/shared';

/** 끌어다 놓거나 붙여넣은 것 중 쓸 파일. 이미지가 없으면 첫 파일을 주어 쓸 수 없는 이유를 알린다. */
export function pickFile(files: Iterable<File> | null | undefined): File | null {
  const list = [...(files ?? [])];
  return list.find(({ type }) => type.startsWith('image/')) ?? list[0] ?? null;
}

/** 확실한 결과와, 눈으로 확인해야 하는 후보로 나눈다. */
export function splitMatches({ matches }: ImageVideoResult): { found: ImageVideoMatch[]; similar: ImageVideoMatch[] } {
  return { found: matches.filter(({ kind }) => kind !== 'similar'), similar: matches.filter(({ kind }) => kind === 'similar') };
}

export const percent = (similarity: number): string => `${Math.round(similarity * 100)}%`;

export function searchedText({ searched, skipped }: ImageVideoResult): string {
  const compared = `영상 ${searched.toLocaleString()}개와 비교했습니다.`;
  return skipped ? `${compared} ${skipped.toLocaleString()}개는 미리보기가 없거나 원본이 바뀌어 비교하지 못했습니다.` : compared;
}

/** 얼굴이 이미지 밖으로 나가도 표시가 이미지를 벗어나지 않게 한다. */
export function boxStyle({ x, y, width, height }: ImageFace['box']): { left: string; top: string; width: string; height: string } {
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const [left, top] = [clamp(x), clamp(y)];
  const css = (value: number) => `${(value * 100).toFixed(2)}%`;
  return { left: css(left), top: css(top), width: css(clamp(x + width) - left), height: css(clamp(y + height) - top) };
}
