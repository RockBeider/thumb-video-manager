export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

/** 올릴 수 없는 이미지이면 이유를 준다. */
export function imageProblem({ type, size }: Pick<File, 'type' | 'size'>): string | null {
  if (!IMAGE_TYPES.includes(type)) return 'JPEG, PNG, WebP 이미지만 올릴 수 있습니다.';
  if (size > MAX_UPLOAD_BYTES) return '이미지는 20MB까지 올릴 수 있습니다.';
  return null;
}
