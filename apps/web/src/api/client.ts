import {
  API,
  type ApiError,
  type CoverCandidate,
  type DeleteResult,
  type DeleteTarget,
  type FaceRef,
  type DuplicateKind,
  type DuplicateListResult,
  type Folder,
  type FolderNode,
  type Group,
  type GroupFilter,
  type ImageLocation,
  type ImagePeopleResult,
  type ImageVideoResult,
  type Job,
  type Person,
  type PersonDetail,
  type PersonTag,
  type Settings,
  type SetupStatus,
  type SuggestionKind,
  type SuggestionListResult,
  type SystemStatus,
  type VideoAssets,
  type VideoGroup,
  type VideoItem,
  type VideoListQuery,
  type VideoListResult,
  type VideoPeople,
} from '@tvm/shared';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ApiError | null;
    throw new Error(body?.error ?? `요청 실패 (${response.status})`);
  }
  return (await response.json()) as T;
}

const sendImage = <T>(method: string, url: string, image: Blob, signal?: AbortSignal) =>
  request<T>(url, { method, body: image, headers: { 'Content-Type': image.type }, ...(signal && { signal }) });

const send = <T>(method: string, url: string, body?: unknown) =>
  request<T>(url, {
    method,
    ...(body !== undefined && { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
  });

function withQuery(url: string, query: object): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  return params.size ? `${url}?${params}` : url;
}

export const api = {
  folders: () => request<Folder[]>(API.folders),
  addFolder: (path: string) => send<Folder>('POST', API.folders, { path }),
  removeFolder: (id: number) => send<{ ok: true }>('DELETE', API.folder(id)),
  scan: (folderId?: number) => send<Job>('POST', API.scan, { folderId }),

  videos: (query: VideoListQuery) => request<VideoListResult>(withQuery(API.videos, query)),
  video: (id: number) => request<VideoItem>(API.video(id)),
  openVideo: (id: number) => send<{ ok: true }>('POST', API.open(id)),
  revealVideo: (id: number) => send<{ ok: true }>('POST', API.reveal(id)),

  groups: () => request<Group[]>(API.groups),
  addGroup: (name: string) => send<Group>('POST', API.groups, { name }),
  renameGroup: (id: number, name: string) => send<Group>('PATCH', API.group(id), { name }),
  removeGroup: (id: number) => send<{ ok: true }>('DELETE', API.group(id)),
  setGroupFolder: (id: number, path: string, included: boolean) => send<Group>('POST', API.groupFolders(id), { path, included }),
  setGroupVideos: (id: number, videoIds: number[], included: boolean) =>
    send<{ changed: number }>('POST', API.groupVideos(id), { videoIds, included }),
  videoGroups: (id: number) => request<VideoGroup[]>(API.videoGroups(id)),
  folderTree: () => request<FolderNode[]>(API.folderTree),

  generate: (options: { videoIds?: number[]; force?: boolean } = {}) => send<Job>('POST', API.generate, options),
  coverCandidates: (id: number) => request<CoverCandidate[]>(API.coverCandidates(id)),
  setCoverTime: (id: number, timeSec: number) => send<VideoAssets>('POST', API.cover(id), { timeSec }),
  uploadCover: (id: number, image: Blob) =>
    sendImage<VideoAssets>('PUT', API.cover(id), image),

  dedupe: () => send<Job>('POST', API.dedupe),
  duplicates: (query: { kind?: DuplicateKind; groupId?: GroupFilter; offset?: number; limit?: number } = {}) =>
    request<DuplicateListResult>(withQuery(API.duplicates, query)),
  ignoreDuplicate: (groupId: number) => send<{ ok: true }>('POST', API.ignoreDuplicate(groupId)),
  deleteDuplicates: (videos: DeleteTarget[]) => send<DeleteResult>('POST', API.deleteDuplicates, { videos }),

  analyzePeople: (options: { videoIds?: number[]; groupId?: GroupFilter; force?: boolean } = {}) =>
    send<Job>('POST', API.analyzePeople, options),
  people: () => request<Person[]>(API.people),
  person: (id: number) => request<PersonDetail>(API.person(id)),
  updatePerson: (id: number, patch: { name?: string | null; coverFaceId?: number }) => send<Person>('PATCH', API.person(id), patch),
  mergePeople: (id: number, personIds: number[]) => send<Person>('POST', API.mergePeople(id), { personIds }),
  moveTracks: (id: number, trackIds: number[], targetId: number | null) => send<Person>('POST', API.moveTracks(id), { trackIds, targetId }),
  suggestions: (kind: SuggestionKind, limit: number) => request<SuggestionListResult>(withQuery(API.peopleSuggestions, { kind, limit })),
  markDistinct: (a: number, b: number) => send<{ ok: true }>('POST', API.peopleDistinct, { a, b }),
  excludeFaces: (faceIds: number[], excluded: boolean) => send<{ changed: number }>('POST', API.excludeFaces, { faceIds, excluded }),
  videoPeople: (id: number) => request<VideoPeople>(API.videoPeople(id)),
  tagPerson: (id: number, tag: PersonTag) => send<Person>('POST', API.videoPeople(id), tag),
  untagPerson: (id: number, personId: number) => send<{ ok: true }>('DELETE', API.videoPerson(id, personId)),
  setPeopleExclusions: (videoIds: number[], excluded: boolean) => send<{ changed: number }>('POST', API.peopleExclusions, { videoIds, excluded }),
  deletePeopleData: () => send<{ ok: true }>('DELETE', API.peopleData),

  searchVideos: (image: Blob, signal: AbortSignal) => sendImage<ImageVideoResult>('POST', API.searchVideos, image, signal),
  searchPeople: (image: Blob, signal: AbortSignal) => sendImage<ImagePeopleResult>('POST', API.searchPeople, image, signal),

  settings: () => request<Settings>(API.settings),
  updateSettings: (patch: Partial<Settings>) => send<Settings>('PATCH', API.settings, patch),
  status: () => request<SystemStatus>(API.status),
  setup: () => request<SetupStatus>(API.setup),
  moveImages: (location: ImageLocation) => send<Job>('POST', API.imageLocation, location),

  jobs: () => request<Job[]>(API.jobs),
  cancelJob: (id: string) => send<{ ok: true }>('POST', API.cancelJob(id)),
};

export const coverUrl = (video: VideoItem): string | null =>
  video.assets?.coverSource ? `${API.cover(video.id)}?v=${video.assets.version}` : null;

export const faceSheetUrl = ({ videoId, sheetVersion }: FaceRef): string => `${API.faceSheet(videoId)}?v=${sheetVersion}`;

export const faceTileUrl = (face: FaceRef): string => `${faceSheetUrl(face)}&tile=${face.tile}`;

export const spriteUrl = (video: VideoItem): string | null =>
  video.assets?.sprite ? `${API.sprite(video.id)}?v=${video.assets.version}` : null;
