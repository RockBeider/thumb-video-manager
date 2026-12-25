import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance } from 'fastify';
import type { GroupFilter, Job, JobType, Settings, Video, VideoItem } from '@tvm/shared';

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

/** 장면에서 찾은 얼굴 하나 */
export interface DetectedFace {
  /** 장면 크기에 대한 비율 0~1. 화면 밖으로 조금 나갈 수 있다. */
  box: { x: number; y: number; width: number; height: number };
  score: number;
  /** 마스크를 썼을 가능성 0~1 */
  mask: number;
  /** 길이가 1인 특징값. 두 얼굴의 내적이 클수록 닮았다. */
  embedding: Float32Array;
  /** 얼굴 부분만 자른 정사각형 RGB 픽셀. 한 변은 FACE_SHEET.tileSize */
  tile: Buffer;
}

export interface FaceEngine {
  /** 모델이나 계산 방식이 바뀌면 값도 바꾼다. 다른 값으로 분석한 영상은 다시 분석한다. */
  algo: string;
  /** 모델을 준비한다. 처음에는 내려받으므로 오래 걸릴 수 있다. */
  prepare(options: { signal: AbortSignal; onMessage: (message: string) => void }): Promise<void>;
  /** 묶기에 쓸 만한 얼굴만 반환한다. */
  detect(frame: Frame): Promise<DetectedFace[]>;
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
  /** 아래 세 폴더의 위치. 설정에 따라 실행 중에도 바뀌므로 값을 따로 보관하지 않는다. */
  imagesDir: string;
  coversDir: string;
  spritesDir: string;
  facesDir: string;
  /** 얼굴 인식 모델을 내려받아 두는 폴더. 처음 쓸 때 만든다. */
  modelsDir: string;
}

export interface CoreDeps {
  db: DatabaseSync;
  paths: Paths;
  settings: SettingsStore;
  ffmpeg: Ffmpeg;
  jobs: JobQueue;
  videos: VideoReader;
}

export interface PeopleAnalyzeOptions {
  videoIds?: number[] | undefined;
  groupId?: GroupFilter | undefined;
  force?: boolean | undefined;
}

export interface PeopleAnalyzer {
  enqueue(options?: PeopleAnalyzeOptions): Job;
  /** 스캔으로 새로 찾거나 바뀐 정상 영상 중 분석 제외되지 않은 영상이 있으면 인물 분석 작업을 대기열에 넣는다. */
  enqueueAfterScan(changedIds: readonly number[]): Job | null;
}

export interface AppDeps extends CoreDeps {
  frames: FrameExtractor;
  hasher: FrameHasher;
  faces: FaceEngine;
  people: PeopleAnalyzer;
}

/** 각 모듈의 index.ts가 내보내는 라우트 등록 함수 */
export type RegisterModule = (app: FastifyInstance, deps: AppDeps) => void;
