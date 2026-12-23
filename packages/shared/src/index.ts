// 서버와 웹이 함께 쓰는 계약. T0 완료 후 동결: 변경이 필요하면 docs/PARALLEL.md의 절차를 따른다.

// ---------- 영상 ----------
export type VideoStatus = 'ok' | 'error' | 'missing';

export interface Folder {
  id: number;
  path: string;
  addedAt: number;
  lastScannedAt: number | null;
  videoCount: number;
}

export interface Video {
  id: number;
  folderId: number;
  path: string;
  fileName: string;
  sizeBytes: number;
  mtimeMs: number;
  /** 파일 크기와 앞뒤 일부로 만든 빠른 해시. 같다고 해서 동일 파일로 확정하면 안 된다. */
  quickHash: string | null;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  bitRate: number | null;
  status: VideoStatus;
  error: string | null;
  addedAt: number;
}

export type CoverSource = 'auto' | 'frame' | 'upload';

export interface SpriteInfo {
  cols: number;
  rows: number;
  count: number;
  tileWidth: number;
  tileHeight: number;
  /** 타일 i의 영상 내 위치(초). 길이는 count와 같다. */
  timesSec: number[];
}

export interface VideoAssets {
  coverSource: CoverSource | null;
  coverTimeSec: number | null;
  sprite: SpriteInfo | null;
  /** 이미지 URL의 캐시 무효화 값. 이미지가 바뀔 때마다 증가한다. */
  version: number;
}

export interface VideoItem extends Video {
  assets: VideoAssets | null;
}

export type VideoSort = 'addedAt' | 'fileName' | 'sizeBytes' | 'durationSec';

export interface VideoListQuery {
  search?: string;
  folderId?: number;
  status?: VideoStatus;
  sort?: VideoSort;
  order?: 'asc' | 'desc';
  offset?: number;
  /** 기본 100, 최대 500 */
  limit?: number;
}

export interface VideoListResult {
  items: VideoItem[];
  total: number;
}

export interface CoverCandidate {
  timeSec: number;
  /** 0~1, 클수록 커버로 적합 */
  score: number;
}

// ---------- 중복 ----------
/** exact: 전체 해시까지 같은 파일, similar: 장면이 유사한 영상 */
export type DuplicateKind = 'exact' | 'similar';

export interface DuplicateMember {
  video: VideoItem;
  /** 대표 영상과의 유사도 0~1. 대표 자신은 1 */
  similarity: number;
  isRepresentative: boolean;
}

export interface DuplicateGroup {
  id: number;
  kind: DuplicateKind;
  members: DuplicateMember[];
  /** 대표를 남기고 나머지를 정리할 때 확보되는 용량 */
  reclaimableBytes: number;
}

export interface DuplicateListResult {
  groups: DuplicateGroup[];
  total: number;
}

// ---------- 작업 ----------
export type JobType = 'scan' | 'generate' | 'dedupe';
export type JobStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface Job {
  id: string;
  type: JobType;
  label: string;
  status: JobStatus;
  processed: number;
  /** 아직 모르면 null */
  total: number | null;
  message: string | null;
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
}

// ---------- 설정 ----------
export interface Settings {
  /** 비어 있으면 자동 탐색 */
  ffmpegPath: string;
  ffprobePath: string;
  /** 한 영상에서 뽑는 장면 수. 스프라이트 타일 수와 같다. */
  frameCount: number;
  /** 스프라이트 타일의 긴 변 픽셀 */
  tileSize: number;
  /** 동시에 실행할 ffmpeg 프로세스 수 */
  ffmpegConcurrency: number;
  /** 이 값 이상이면 similar로 묶는다. 0~1 */
  similarityThreshold: number;
  videoExtensions: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  ffmpegPath: '',
  ffprobePath: '',
  frameCount: 100,
  tileSize: 240,
  ffmpegConcurrency: 4,
  similarityThreshold: 0.85,
  videoExtensions: ['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.webm', '.m4v', '.ts', '.m2ts', '.mpg', '.mpeg', '.flv'],
};

export interface SystemStatus {
  ffmpeg: { path: string; version: string } | null;
  ffprobe: { path: string; version: string } | null;
  dataDir: string;
  cacheBytes: number;
}

export interface TrashResult {
  trashed: number[];
  failed: { id: number; reason: string }[];
}

export interface ApiError {
  error: string;
}

// ---------- HTTP API ----------
// 구현 담당은 docs/PARALLEL.md의 표를 따른다.
export const API = {
  folders: '/api/folders', //                     GET Folder[] / POST {path} -> Folder
  folder: (id: number) => `/api/folders/${id}`, // DELETE (DB 기록만 제거)
  scan: '/api/scan', //                           POST {folderId?} -> Job
  videos: '/api/videos', //                       GET VideoListQuery -> VideoListResult
  video: (id: number) => `/api/videos/${id}`, //  GET VideoItem

  generate: '/api/generate', //                   POST {videoIds?, force?} -> Job
  cover: (id: number) => `/api/videos/${id}/cover`, //   GET 이미지 / POST {timeSec} / PUT 이미지 본문 -> VideoAssets
  coverCandidates: (id: number) => `/api/videos/${id}/cover-candidates`, // GET CoverCandidate[]
  sprite: (id: number) => `/api/videos/${id}/sprite`, // GET 이미지

  dedupe: '/api/dedupe', //                       POST -> Job
  duplicates: '/api/duplicates', //               GET {kind?, offset?, limit?} -> DuplicateListResult
  ignoreDuplicate: (groupId: number) => `/api/duplicates/${groupId}/ignore`, // POST: 이 묶음은 중복이 아님

  settings: '/api/settings', //                   GET Settings / PATCH Partial<Settings> -> Settings
  status: '/api/status', //                       GET SystemStatus
  open: (id: number) => `/api/videos/${id}/open`, //     POST 기본 플레이어로 열기
  reveal: (id: number) => `/api/videos/${id}/reveal`, // POST 탐색기에서 보기
  trash: '/api/videos/trash', //                  POST {ids} -> TrashResult

  jobs: '/api/jobs', //                           GET Job[]
  jobEvents: '/api/jobs/events', //               GET SSE, data: Job
  cancelJob: (id: string) => `/api/jobs/${id}/cancel`, // POST
} as const;
