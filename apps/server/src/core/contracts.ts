import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import type { Job, JobType, Settings, Video, VideoItem } from '@tvm/shared';

// 서버 모듈 사이의 계약. T0 완료 후 동결.

/** 한 장면. 압축하지 않은 RGB 픽셀(3채널)이라 스프라이트와 해시가 다시 디코딩하지 않는다. */
export interface Frame {
  timeSec: number;
  width: number;
  height: number;
  data: Buffer;
}

export interface ExtractOptions {
  /** 결과 이미지의 긴 변 픽셀 */
  size: number;
  signal?: AbortSignal;
}

/** T2가 구현하고 T3가 사용한다. */
export interface FrameExtractor {
  /** 지정한 시각의 장면들을 입력 순서대로 반환한다. 추출에 실패한 시각은 결과에서 빠진다. */
  extractAt(video: Video, timesSec: number[], options: ExtractOptions): Promise<Frame[]>;
}

/** T3가 구현하고 T2가 장면 추출 직후 호출한다. 덕분에 영상마다 장면을 한 번만 추출한다. */
export interface FrameHasher {
  saveFrameHashes(video: Video, frames: Frame[]): void;
}

export interface JobContext {
  signal: AbortSignal;
  progress(update: { processed?: number; total?: number; message?: string }): void;
}

export interface JobQueue {
  /** 같은 key의 작업이 대기 중이거나 실행 중이면 새로 만들지 않고 그 작업을 반환한다. */
  enqueue(type: JobType, label: string, run: (ctx: JobContext) => Promise<void>, key?: string): Job;
  list(): Job[];
  cancel(id: string): boolean;
  subscribe(listener: (job: Job) => void): () => void;
  /** 대기 중이거나 실행 중인 작업이 모두 끝날 때까지 기다린다. */
  idle(): Promise<void>;
}

export interface VideoReader {
  get(id: number): VideoItem | null;
  getMany(ids: number[]): VideoItem[];
}

export interface SettingsStore {
  get(): Settings;
  update(patch: Partial<Settings>): Settings;
}

export interface RunResult {
  stdout: Buffer;
  stderr: string;
}

export interface Ffmpeg {
  /** 실행 파일을 찾지 못하면 null */
  locate(tool: 'ffmpeg' | 'ffprobe'): string | null;
  /** 종료 코드가 0이 아니면 거부한다. 동시 실행 수는 설정값으로 제한된다. */
  run(tool: 'ffmpeg' | 'ffprobe', args: string[], options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<RunResult>;
}

export interface Paths {
  dataDir: string;
  dbFile: string;
  coversDir: string;
  spritesDir: string;
}

export interface CoreDeps {
  db: DatabaseSync;
  paths: Paths;
  settings: SettingsStore;
  ffmpeg: Ffmpeg;
  jobs: JobQueue;
  videos: VideoReader;
}

export interface AppDeps extends CoreDeps {
  frames: FrameExtractor;
  hasher: FrameHasher;
}

/** 각 모듈의 index.ts가 내보내는 라우트 등록 함수 */
export type RegisterModule = (app: FastifyInstance, deps: AppDeps) => void;
