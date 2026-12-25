import type { SetupStatus } from '@tvm/shared';

/** 찾지 못한 실행 파일의 이름. 모두 있으면 null */
export function missingTools(status: Pick<SetupStatus, 'ffmpeg' | 'ffprobe'>): string | null {
  const missing = (['ffmpeg', 'ffprobe'] as const).filter((tool) => !status[tool]);
  return missing.length ? missing.join(', ') : null;
}
