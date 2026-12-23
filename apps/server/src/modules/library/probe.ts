import type { Video } from '@tvm/shared';
import type { Ffmpeg } from '../../core/contracts.ts';

export type VideoMeta = Pick<Video, 'durationSec' | 'width' | 'height' | 'fps' | 'videoCodec' | 'audioCodec' | 'bitRate'>;

interface Stream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
  disposition?: { attached_pic?: number };
  side_data_list?: { rotation?: number }[];
}

export interface ProbeOutput {
  streams?: Stream[];
  format?: { duration?: string; bit_rate?: string };
}

const positive = (value: string | number | undefined): number | null => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const ratio = (value: string | undefined): number | null => {
  const [num, den] = (value ?? '').split('/').map(Number);
  return num && den ? Math.round((num / den) * 1000) / 1000 : null;
};

export function parseProbe(output: ProbeOutput): VideoMeta {
  const streams = output.streams ?? [];
  // 앨범 표지처럼 파일에 첨부된 그림도 video 스트림으로 나오므로 제외한다.
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!video) throw new Error('영상 스트림이 없습니다.');
  const audio = streams.find((s) => s.codec_type === 'audio');

  const rotation = video.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0;
  const sideways = Math.abs(rotation) % 180 === 90;
  const width = positive(video.width);
  const height = positive(video.height);
  return {
    durationSec: positive(output.format?.duration) ?? positive(video.duration),
    width: sideways ? height : width,
    height: sideways ? width : height,
    fps: ratio(video.avg_frame_rate) ?? ratio(video.r_frame_rate),
    videoCodec: video.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    bitRate: positive(output.format?.bit_rate),
  };
}

export async function probeVideo(ffmpeg: Ffmpeg, path: string, signal?: AbortSignal): Promise<VideoMeta> {
  const { stdout } = await ffmpeg.run(
    'ffprobe',
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-i', path],
    { timeoutMs: 60_000, ...(signal && { signal }) },
  );
  return parseProbe(JSON.parse(stdout.toString('utf8')) as ProbeOutput);
}
