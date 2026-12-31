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

export type VideoSort = 'mtimeMs' | 'fileName' | 'sizeBytes' | 'durationSec';

export interface VideoListQuery {
  search?: string;
  folderId?: number;
  groupId?: GroupFilter;
  /** 폴더 지정으로 이 그룹에 들어왔지만 직접 제외한 영상만 */
  excludedFrom?: number;
  /** 이 인물이 나온 영상만 */
  personId?: number;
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

// ---------- 그룹 ----------
/** 사용자가 이름을 붙인 영상 구분. 중복 묶음(DuplicateGroup)과는 다르다. */
export interface Group {
  id: number;
  name: string;
  /** 하위 폴더와 이후에 추가되는 영상까지 모두 포함한다. */
  folders: string[];
  videoCount: number;
  /** 지정한 폴더 안에 있지만 직접 제외한 영상 수 */
  excludedCount: number;
}

/** 그룹 번호, 또는 어느 그룹에도 속하지 않은 영상 */
export type GroupFilter = number | 'none';

/** video: 직접 지정, folder: 폴더 지정으로 포함, excluded: 폴더 지정에서 제외, none: 속하지 않음 */
export type VideoGroupState = 'video' | 'folder' | 'excluded' | 'none';

export interface VideoGroup {
  id: number;
  name: string;
  state: VideoGroupState;
}

/** 등록한 폴더와, 영상이 있는 하위 폴더. 상위 폴더 바로 뒤에 하위 폴더가 온다. */
export interface FolderNode {
  path: string;
  name: string;
  /** 등록한 폴더가 0 */
  depth: number;
  /** 하위 폴더의 영상까지 센다. */
  videoCount: number;
}

// ---------- 중복 ----------
/** exact: 전체 해시까지 같은 파일, similar: 장면이 유사한 영상 */
export type DuplicateKind = 'exact' | 'similar';

export interface DuplicateMember {
  video: VideoItem;
  /** 대표 영상과의 유사도 0~1. 대표 자신은 1 */
  similarity: number;
  isRepresentative: boolean;
  /** 그룹으로 걸러 조회했을 때만 있다. 비교를 위해 함께 보여주는 그룹 밖 영상은 false */
  inGroup?: boolean;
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

// ---------- 인물 ----------
/** 얼굴 시트: 한 영상의 얼굴을 정사각형 칸에 차례로 모은 이미지. tileSize는 새로 만드는 시트의 값이다. */
export const FACE_SHEET = { cols: 20, tileSize: 192 } as const;

export interface FaceRef {
  id: number;
  videoId: number;
  timeSec: number;
  /** 얼굴 시트에서 몇 번째 칸인지. 0부터 센다. */
  tile: number;
  /** 이 시트에서 한 칸의 한 변(px). 예전에 만든 시트는 FACE_SHEET.tileSize와 다르다. */
  tileSize: number;
  /** 얼굴 시트 URL의 캐시 무효화 값 */
  sheetVersion: number;
}

/** 얼굴이 닮아 같은 사람으로 묶인 영상들. 신원을 뜻하지 않으며 이름은 사용자가 붙인다. */
export interface Person {
  id: number;
  name: string | null;
  /** 사용자가 이름을 짓거나 고친 인물. 자동으로 다시 묶지 않는다. */
  confirmed: boolean;
  /** 나온 영상에서 모두 마스크를 썼다. 닮은 정도를 믿기 어려워 자동으로 묶지 않는다. */
  masked: boolean;
  videoCount: number;
  faceCount: number;
  cover: FaceRef | null;
}

/** 한 영상에 나온 한 사람. 같은 사람이 한 영상에서 여러 등장으로 나뉠 수도 있다. */
export interface PersonTrack {
  id: number;
  video: VideoItem;
  faces: FaceRef[];
}

export interface PersonDetail extends Person {
  tracks: PersonTrack[];
  manualVideos: VideoItem[];
}

/** masked: 둘 다 마스크를 쓴 등장만 있는 쌍, bare: 나머지 */
export type SuggestionKind = 'bare' | 'masked';

/** 같은 사람일 수 있는 두 인물. faces는 비교하기 좋게 고르게 고른 얼굴이다. */
export interface PersonSuggestion {
  similarity: number;
  pair: [SuggestedPerson, SuggestedPerson];
}

export interface SuggestedPerson {
  person: Person;
  faces: FaceRef[];
}

export interface SuggestionListResult {
  /** 많이 닮은 순 */
  items: PersonSuggestion[];
  totals: Record<SuggestionKind, number>;
}

/** none: 분석 전, stale: 분석한 뒤 원본이 바뀜, excluded: 사용자가 분석에서 제외 */
export type FaceScanState = 'none' | 'done' | 'stale' | 'excluded';

export type PersonTag = { personId: number } | { name: string };

export interface VideoPeople {
  state: FaceScanState;
  people: { person: Person; faces: FaceRef[]; manual: boolean }[];
}

// ---------- 이미지로 찾기 ----------
/** scene: 같은 장면이 있다, duplicate: 그 영상과 같은 중복 묶음에 있다, similar: 닮았지만 확실하지 않다 */
export type ImageMatchKind = 'scene' | 'duplicate' | 'similar';

export interface ImageVideoMatch {
  kind: ImageMatchKind;
  video: VideoItem;
  /** 가장 닮은 장면의 점수 0~1과 시각. 비교하지 못한 duplicate는 null */
  similarity: number | null;
  timeSec: number | null;
}

export interface ImageVideoResult {
  /** scene, duplicate, similar 순서이며 같은 종류에서는 많이 닮은 순 */
  matches: ImageVideoMatch[];
  /** 비교한 영상 수 */
  searched: number;
  /** 미리보기가 없거나 원본이 바뀌어 비교하지 못한 영상 수 */
  skipped: number;
}

export interface ImagePersonMatch {
  person: Person;
  similarity: number;
  /** 같은 사람일 가능성이 높다. 마스크를 쓴 얼굴은 믿기 어려워 항상 false */
  likely: boolean;
}

export interface ImageFace {
  /** 이미지 크기에 대한 비율 0~1. 이미지 밖으로 조금 나갈 수 있다. */
  box: { x: number; y: number; width: number; height: number };
  masked: boolean;
  /** 많이 닮은 순 */
  matches: ImagePersonMatch[];
}

export interface ImagePeopleResult {
  /** 왼쪽부터 */
  faces: ImageFace[];
  /** 비교할 인물이 하나도 없으면 false */
  hasPeople: boolean;
}

// ---------- 작업 ----------
export type JobType = 'scan' | 'generate' | 'dedupe' | 'faces' | 'images';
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
/** 커버에 마우스를 올렸을 때 장면을 넘기는 방식. scrub은 마우스 이동, auto는 자동 넘김 */
export const HOVER_MODES = ['scrub', 'auto'] as const;
export type HoverMode = (typeof HOVER_MODES)[number];

/** 미리보기 장면 수의 단위마다 입력할 수 있는 범위. percent는 영상마다 저장된 장면 수에 대한 비율이다. */
export const HOVER_AMOUNT_RANGES = { count: [2, 400], percent: [1, 100] } as const;
export type HoverUnit = keyof typeof HOVER_AMOUNT_RANGES;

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
  /** 스캔으로 새 영상이나 바뀐 영상을 찾으면 인물 분석을 자동으로 이어서 실행한다. */
  autoAnalyzePeople: boolean;
  hoverMode: HoverMode;
  /** 미리보기로 보여줄 장면 수. 단위는 hoverUnit */
  hoverAmount: number;
  hoverUnit: HoverUnit;
  /** 자동 넘김에서 한 장면을 보여주는 시간(초) */
  hoverIntervalSec: number;
  /** 커버, 스프라이트, 얼굴 이미지를 두는 폴더. 비어 있으면 데이터 폴더. API.imageLocation으로만 바꾼다. */
  imageDir: string;
}

export const DEFAULT_SETTINGS: Settings = {
  ffmpegPath: '',
  ffprobePath: '',
  frameCount: 100,
  tileSize: 240,
  ffmpegConcurrency: 4,
  similarityThreshold: 0.85,
  videoExtensions: ['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.webm', '.m4v', '.ts', '.m2ts', '.mpg', '.mpeg', '.flv'],
  autoAnalyzePeople: true,
  hoverMode: 'scrub',
  hoverAmount: 20,
  hoverUnit: 'count',
  hoverIntervalSec: 0.8,
  imageDir: '',
};

/** 영상을 처리하는 데 필요한 것이 갖춰졌는지. 모든 화면에서 확인하므로 가볍게 본다. */
export interface SetupStatus {
  ffmpeg: boolean;
  ffprobe: boolean;
  /** 실제로 쓰는 이미지 폴더 */
  imageDir: string;
  imageDirIsDefault: boolean;
  /** 드라이브가 분리되는 등 이미지 폴더에 접근할 수 없으면 false */
  imagesAvailable: boolean;
}

export interface ImageLocation {
  /** 이미지를 저장할 폴더. 비어 있으면 데이터 폴더 */
  path: string;
  /** 지금 폴더에 접근할 수 없을 때, 이전 이미지를 옮기지 않고 위치만 바꾼다. */
  abandon?: boolean;
}

/** ffmpeg가 없을 때 안내하는 주소. 설치본이 밖으로 여는 주소는 이것뿐이다. */
export const FFMPEG_DOWNLOAD_URL = 'https://ffmpeg.org/download.html';

export interface SystemStatus {
  ffmpeg: { path: string; version: string } | null;
  ffprobe: { path: string; version: string } | null;
  dataDir: string;
  /** 커버와 스프라이트 */
  cacheBytes: number;
  /** 얼굴 이미지와 특징값 */
  faceBytes: number;
  manualTagCount: number;
}

export interface TrashResult {
  trashed: number[];
  failed: { id: number; reason: string }[];
}

/** 영구 삭제할 영상. id 외의 값은 사용자가 확인한 파일과 지금 기록이 같은지 대조하는 데만 쓴다. */
export type DeleteTarget = Pick<Video, 'id' | 'path' | 'sizeBytes' | 'mtimeMs'>;

export interface DeleteResult {
  deleted: number[];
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

  groups: '/api/groups', //                       GET Group[] / POST {name} -> Group
  group: (id: number) => `/api/groups/${id}`, //  PATCH {name} -> Group / DELETE (영상과 파일은 그대로)
  groupFolders: (id: number) => `/api/groups/${id}/folders`, // POST {path, included} -> Group
  groupVideos: (id: number) => `/api/groups/${id}/videos`, //   POST {videoIds, included} -> {changed}
  videoGroups: (id: number) => `/api/videos/${id}/groups`, //   GET VideoGroup[]. 모든 그룹과의 관계
  folderTree: '/api/folder-tree', //              GET FolderNode[]

  dedupe: '/api/dedupe', //                       POST -> Job
  duplicates: '/api/duplicates', //               GET {kind?, groupId?, offset?, limit?} -> DuplicateListResult
  ignoreDuplicate: (groupId: number) => `/api/duplicates/${groupId}/ignore`, // POST: 이 묶음은 중복이 아님
  deleteDuplicates: '/api/duplicates/delete', //  POST {videos: DeleteTarget[]} -> DeleteResult. 휴지통을 거치지 않는다

  analyzePeople: '/api/people/analyze', //       POST {videoIds?, groupId?, force?} -> Job
  people: '/api/people', //                       GET Person[]. 많이 나온 순
  person: (id: number) => `/api/people/${id}`, // GET PersonDetail / PATCH {name?, coverFaceId?} -> Person
  mergePeople: (id: number) => `/api/people/${id}/merge`, // POST {personIds} -> Person. id에 합치며 되돌릴 수 없다
  moveTracks: (id: number) => `/api/people/${id}/move`, //   POST {trackIds, targetId} -> Person. targetId가 null이면 새 인물
  peopleSuggestions: '/api/people/suggestions', // GET {kind, limit?} -> SuggestionListResult
  peopleDistinct: '/api/people/distinct', //      POST {a, b}: 두 인물은 다른 사람
  excludeFaces: '/api/faces/exclude', //          POST {faceIds, excluded} -> {changed}
  peopleExclusions: '/api/people/exclusions', //  POST {videoIds, excluded} -> {changed}. 제외하면 얼굴 데이터를 지운다
  peopleData: '/api/people/data', //              DELETE 모든 얼굴 데이터. 제외 목록은 남는다. 얼굴이 든 이전 DB 백업도 지운다
  videoPeople: (id: number) => `/api/videos/${id}/people`, // GET VideoPeople / POST PersonTag -> Person
  videoPerson: (id: number, personId: number) => `/api/videos/${id}/people/${personId}`, // DELETE 직접 지정 해제
  faceSheet: (id: number) => `/api/videos/${id}/faces`, //    GET {tile?} -> 이미지. tile을 주면 그 칸만

  searchVideos: '/api/search/videos', //          POST 이미지 본문 -> ImageVideoResult. 이미지는 저장하지 않는다
  searchPeople: '/api/search/people', //          POST 이미지 본문 -> ImagePeopleResult. 얼굴 특징값도 저장하지 않는다

  settings: '/api/settings', //                   GET Settings / PATCH Partial<Settings> -> Settings
  status: '/api/status', //                       GET SystemStatus
  setup: '/api/setup', //                         GET SetupStatus
  imageLocation: '/api/images/location', //       POST ImageLocation -> Job. 이미지를 옮기고 저장 위치를 바꾼다
  open: (id: number) => `/api/videos/${id}/open`, //     POST 기본 플레이어로 열기
  reveal: (id: number) => `/api/videos/${id}/reveal`, // POST 탐색기에서 보기
  trash: '/api/videos/trash', //                  POST {ids} -> TrashResult

  jobs: '/api/jobs', //                           GET Job[]
  jobEvents: '/api/jobs/events', //               GET SSE, data: Job
  cancelJob: (id: string) => `/api/jobs/${id}/cancel`, // POST
} as const;
