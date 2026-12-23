import type { Video } from '@tvm/shared';
import type { CoreDeps, Frame, FrameExtractor } from '../../core/contracts.ts';

/**
 * 한 프로세스에 묶는 장면 수. 장면마다 프로세스를 띄우는 것보다 저해상도에서 크게, 1080p에서 조금 빠르다.
 * 더 키우면 한 묶음이 오래 걸려 진행 중에 들어온 커버 지정 요청이 늦어진다.
 */
const BATCH_SIZE = 10;
const ACCURATE_BATCH_SIZE = 100;
const FAST_TIMEOUT_MS = 5 * 60_000;
const ACCURATE_TIMEOUT_MS = 30 * 60_000;

const PPM_OUTPUT = ['-fps_mode', 'passthrough', '-f', 'image2pipe', '-c:v', 'ppm', 'pipe:1'];

/** 비정방 픽셀을 펴서 화면 비율을 유지하고 긴 변을 size에 맞춘다. */
function scaleFilter(size: number): string {
  const wide = 'gte(iw*sar,ih)';
  const w = `if(${wide},${size},max(1,round(${size}*iw*sar/ih)))`;
  const h = `if(${wide},max(1,round(${size}*ih/(iw*sar))),${size})`;
  return `scale=w='${w}':h='${h}',setsar=1,format=rgb24`;
}

const labels = (count: number, prefix: string) => Array.from({ length: count }, (_, i) => `[${prefix}${i}]`).join('');

/** 시각마다 입력을 따로 열어 가까운 키프레임부터 디코딩한다. V는 첨부 그림을 뺀 영상 스트림이다. */
function fastArgs(path: string, times: string[], size: number): string[] {
  const inputs = times.flatMap((time) => ['-threads', '1', '-ss', time, '-i', path]);
  const scale = scaleFilter(size);
  const chains = times.map((_, i) => `[${i}:V:0]trim=end_frame=1,${scale}[v${i}]`);
  const graph = [...chains, `${labels(times.length, 'v')}concat=n=${times.length}[out]`].join(';');
  return ['-v', 'error', '-nostdin', ...inputs, '-filter_complex', graph, '-map', '[out]', ...PPM_OUTPUT];
}

/** 처음부터 한 번만 디코딩하면서 각 시각 이후의 첫 장면을 고른다. times는 오름차순이어야 한다. */
function accurateArgs(path: string, times: string[], size: number): string[] {
  const chains = times.map((time, i) => `[s${i}]trim=start=${time},trim=end_frame=1,setpts=0[v${i}]`);
  const graph = [
    `[0:V:0]split=${times.length}${labels(times.length, 's')}`,
    ...chains,
    `${labels(times.length, 'v')}concat=n=${times.length},${scaleFilter(size)}[out]`,
  ].join(';');
  return ['-v', 'error', '-nostdin', '-i', path, '-filter_complex', graph, '-map', '[out]', ...PPM_OUTPUT];
}

type Image = Omit<Frame, 'timeSec'>;

/** 이어 붙은 PPM(P6, 8비트) 이미지를 나눈다. 끝이 잘린 이미지는 버린다. */
export function parsePpm(output: Buffer): Image[] {
  const images: Image[] = [];
  let offset = 0;
  while (offset < output.length) {
    const header = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(output.toString('latin1', offset, offset + 40));
    if (!header) break;
    const [width, height] = [Number(header[1]), Number(header[2])];
    const start = offset + header[0].length;
    offset = start + width * height * 3;
    if (offset > output.length) break;
    images.push({ width, height, data: output.subarray(start, offset) });
  }
  return images;
}

function chunk<T>(items: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
}

export function createFrameExtractor({ ffmpeg, settings }: CoreDeps): FrameExtractor {
  return {
    async extractAt(video: Video, timesSec, { size, signal }) {
      signal?.throwIfAborted();
      if (!timesSec.length) return [];
      if (!ffmpeg.locate('ffmpeg')) throw new Error('ffmpeg 실행 파일을 찾을 수 없습니다. 설정에서 경로를 지정하세요.');

      const found = new Map<number, Image>();
      /** 결과가 비거나 읽기에 실패하면 빈 배열. 취소만 오류로 전달한다. */
      const run = async (args: string[], timeoutMs: number): Promise<Image[]> => {
        try {
          const { stdout } = await ffmpeg.run('ffmpeg', args, { timeoutMs, ...(signal && { signal }) });
          return parsePpm(stdout);
        } catch {
          signal?.throwIfAborted();
          return [];
        }
      };
      const format = (index: number) => Math.max(0, timesSec[index]!).toFixed(3);
      const fast = async (indexes: number[]): Promise<void> => {
        const images = await run(fastArgs(video.path, indexes.map(format), size), FAST_TIMEOUT_MS);
        if (images.length === indexes.length) indexes.forEach((index, i) => found.set(index, images[i]!));
        // 일부만 나오면 어느 시각이 빠졌는지 알 수 없으므로 한 장씩 다시 뽑는다.
        else if (indexes.length > 1) for (const index of indexes) await fast([index]);
      };

      // 묶음을 한꺼번에 대기열에 넣으면 다른 요청이 끝까지 기다려야 하므로 동시 실행 수만큼만 넣는다.
      const batches = chunk([...timesSec.keys()], BATCH_SIZE);
      const worker = async () => {
        for (let batch = batches.shift(); batch; batch = batches.shift()) await fast(batch);
      };
      const workers = Array.from({ length: Math.max(1, settings.get().ffmpegConcurrency) }, worker);
      const failure = (await Promise.allSettled(workers)).find((result) => result.status === 'rejected');
      if (failure) throw failure.reason;

      // 시각 순서로 디코딩하므로 결과가 모자라면 빠진 것은 항상 뒤쪽 시각이다.
      const missing = [...timesSec.keys()].filter((i) => !found.has(i)).sort((a, b) => timesSec[a]! - timesSec[b]!);
      for (const indexes of chunk(missing, ACCURATE_BATCH_SIZE)) {
        const images = await run(accurateArgs(video.path, indexes.map(format), size), ACCURATE_TIMEOUT_MS);
        images.forEach((image, i) => found.set(indexes[i]!, image));
        if (images.length < indexes.length) break;
      }

      return timesSec.flatMap((timeSec, i) => {
        const image = found.get(i);
        return image ? [{ timeSec, ...image }] : [];
      });
    },
  };
}
