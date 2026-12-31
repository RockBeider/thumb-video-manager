import { readdir, stat } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { DEFAULT_SETTINGS, HOVER_AMOUNT_RANGES, HOVER_MODES, type HoverMode, type HoverUnit, type Settings, type SystemStatus } from '@tvm/shared';
import type { CoreDeps, Ffmpeg } from '../../core/contracts.ts';
import { HttpError } from '../../core/errors.ts';
import { createFfmpeg } from '../../core/ffmpeg.ts';
import { imagesAvailable } from '../../core/image-dir.ts';

const ranges = {
  frameCount: [10, 400],
  tileSize: [80, 480],
  ffmpegConcurrency: [1, 16],
  similarityThreshold: [0.5, 1],
  hoverAmount: [1, 400],
  hoverIntervalSec: [0.2, 5],
} as const;
const decimals: readonly string[] = ['similarityThreshold', 'hoverIntervalSec'];

async function describe(runner: Ffmpeg, tool: 'ffmpeg' | 'ffprobe') {
  const path = runner.locate(tool);
  if (!path) return null;
  try {
    const { stdout } = await runner.run(tool, ['-version'], { timeoutMs: 5000 });
    const version = stdout.toString().split(/\r?\n/)[0]!.trim();
    return version.startsWith(tool + ' version ') ? { path, version } : null;
  } catch {
    return null;
  }
}

export async function updateSettings({ settings }: CoreDeps, body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, '설정 객체가 필요합니다.');
  const patch: Partial<Settings> = {};
  for (const [key, value] of Object.entries(body)) {
    if (!Object.hasOwn(DEFAULT_SETTINGS, key)) throw new HttpError(400, '알 수 없는 설정입니다. ' + key);
    if (key === 'videoExtensions') {
      if (!Array.isArray(value) || !value.length) throw new HttpError(400, '영상 확장자를 입력하세요.');
      patch.videoExtensions = [...new Set(value.map((entry: unknown) => {
        if (typeof entry !== 'string' || !/^\.?[a-z0-9]+$/i.test(entry.trim())) {
          throw new HttpError(400, '확장자는 영문과 숫자로 입력하세요.');
        }
        return '.' + entry.trim().toLowerCase().replace(/^\./, '');
      }))];
    } else if (key === 'ffmpegPath' || key === 'ffprobePath') {
      if (typeof value !== 'string') throw new HttpError(400, '실행 파일 경로를 입력하세요.');
      // 탐색기의 "경로로 복사"는 큰따옴표를 붙인다.
      patch[key] = value.trim().replace(/^"(.*)"$/, '$1');
    } else if (key === 'imageDir') {
      throw new HttpError(400, '저장 위치는 이미지를 옮기는 기능으로 바꾸세요.');
    } else if (key === 'autoAnalyzePeople') {
      if (typeof value !== 'boolean') throw new HttpError(400, '인물 자동 분석 설정은 참/거짓 값이어야 합니다.');
      patch.autoAnalyzePeople = value;
    } else if (key === 'hoverMode') {
      if (!HOVER_MODES.includes(value as HoverMode)) throw new HttpError(400, '미리보기 방식을 확인하세요.');
      patch.hoverMode = value as HoverMode;
    } else if (key === 'hoverUnit') {
      if (typeof value !== 'string' || !Object.hasOwn(HOVER_AMOUNT_RANGES, value)) throw new HttpError(400, '미리보기 장면 수의 단위를 확인하세요.');
      patch.hoverUnit = value as HoverUnit;
    } else {
      const field = key as keyof typeof ranges;
      const [min, max] = ranges[field];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max ||
          (!decimals.includes(field) && !Number.isInteger(value))) {
        throw new HttpError(400, key + ' 값은 ' + min + '~' + max + ' 범위로 입력하세요.');
      }
      patch[field] = value;
    }
  }

  // 허용 범위가 단위마다 다르므로, 한쪽만 바꿔도 저장된 값과 합쳐서 확인한다.
  if (patch.hoverAmount !== undefined || patch.hoverUnit !== undefined) {
    const { hoverAmount, hoverUnit } = { ...settings.get(), ...patch };
    const [min, max] = HOVER_AMOUNT_RANGES[hoverUnit];
    if (hoverAmount < min || hoverAmount > max) {
      throw new HttpError(400, '미리보기 장면 수는 ' + min + '~' + max + (hoverUnit === 'percent' ? '%' : '장') + ' 범위로 입력하세요.');
    }
  }

  // 검증 중에는 다른 작업이 사용하는 설정을 바꾸지 않는다.
  const candidate = createFfmpeg({ ...settings, get: () => ({ ...settings.get(), ...patch }) });
  for (const tool of ['ffmpeg', 'ffprobe'] as const) {
    const path = tool === 'ffmpeg' ? patch.ffmpegPath : patch.ffprobePath;
    if (!path) continue;
    const name = basename(path).toLowerCase();
    if (!isAbsolute(path) || ![tool, tool + '.exe'].includes(name) ||
        !(await stat(path).catch(() => null))?.isFile() || !(await describe(candidate, tool))) {
      throw new HttpError(400, tool + ' 실행 파일의 전체 경로와 버전을 확인하세요.');
    }
  }
  return settings.update(patch);
}

async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    try {
      if (entry.isDirectory()) total += await folderBytes(path);
      else if (entry.isFile()) total += (await stat(path)).size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return total;
}

export async function systemStatus({ db, ffmpeg: runner, paths }: CoreDeps): Promise<SystemStatus> {
  const available = await imagesAvailable(paths);
  const imageBytes = (dir: string) => (available ? folderBytes(dir) : 0);
  const [ffmpeg, ffprobe, covers, sprites, faces] = await Promise.all([
    describe(runner, 'ffmpeg'), describe(runner, 'ffprobe'),
    imageBytes(paths.coversDir), imageBytes(paths.spritesDir), imageBytes(paths.facesDir),
  ]);
  const { features } = db.prepare('SELECT COALESCE(SUM(LENGTH(embedding)), 0) AS features FROM faces').get() as { features: number };
  const manualTagCount = Number(db.prepare('SELECT COUNT(*) AS n FROM video_people').get()!.n);
  return { ffmpeg, ffprobe, manualTagCount, dataDir: paths.dataDir, cacheBytes: covers + sprites, faceBytes: faces + features };
}
