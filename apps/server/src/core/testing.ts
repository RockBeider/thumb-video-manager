import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { createApp, type AppOptions } from '../app.ts';

/** 임시 폴더에 앱을 띄운다. 테스트가 끝나면 닫고 지운다. videosDir에 시험용 영상을 만들어 쓴다. */
export async function createTestApp(t: TestContext, options: Omit<AppOptions, 'dataDir'> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tvm-test-'));
  const videosDir = join(root, 'videos');
  mkdirSync(videosDir);
  const { app, deps } = await createApp({ dataDir: join(root, 'data'), ...options });
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  return {
    app,
    deps,
    videosDir,
    /** source는 ffmpeg lavfi 입력. 값이 다르면 내용이 다른 영상이 된다. */
    makeVideo(name: string, { source = 'testsrc2', seconds = 2, size = '320x180', args = [] as string[] } = {}): string {
      const file = join(videosDir, name);
      mkdirSync(dirname(file), { recursive: true });
      const ffmpeg = deps.ffmpeg.locate('ffmpeg');
      if (!ffmpeg) throw new Error('테스트에는 ffmpeg가 필요합니다.');
      const input = `${source}=size=${size}:rate=10:duration=${seconds}`;
      const result = spawnSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', input, '-pix_fmt', 'yuv420p', ...args, file]);
      if (result.status !== 0) throw new Error(result.stderr.toString());
      return file;
    },
  };
}
