import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import type { FaceRef, Person, PersonDetail } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { invalidatePeople, personKey } from '../../api/queries.ts';
import { FaceTile } from '../../components/FaceTile.tsx';
import { formatDuration } from '../../components/format.ts';
import { personLabel } from '../../components/person.ts';
import { byVideo, emptiedTracks, mergeQuestion, spread, type PersonVideo } from './logic.ts';
import { ErrorMessage, MaskedBadge } from './parts.tsx';
import { PersonPicker } from './PersonPicker.tsx';

/** 접었을 때 영상마다 보여주는 얼굴 수 */
const FOLDED_FACES = 10;

/** 영상과 얼굴은 할 수 있는 일이 달라 한 번에 한 종류만 고른다. */
interface Selection {
  kind: 'videos' | 'faces';
  ids: ReadonlySet<number>;
}
const NOTHING: Selection = { kind: 'videos', ids: new Set() };

function PeopleLink() {
  const { search } = useLocation();
  return <Link to={{ pathname: '/people', search }}>인물 목록으로</Link>;
}

export function PersonPage() {
  const id = Number(useParams().id);
  const person = useQuery({ queryKey: personKey(id), queryFn: () => api.person(id), enabled: Number.isSafeInteger(id) });
  if (person.data) return <PersonView key={id} person={person.data} />;
  return (
    <div className="people">
      <PeopleLink />
      {person.isLoading && <p className="hint">인물을 불러오는 중입니다.</p>}
      {!person.isLoading && <p className="empty hint" role="alert">{person.error?.message ?? '인물을 찾을 수 없습니다.'}</p>}
    </div>
  );
}

function PersonView({ person }: { person: PersonDetail }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [selection, setSelection] = useState(NOTHING);
  const [picking, setPicking] = useState<'merge' | 'move' | null>(null);
  const [notice, setNotice] = useState<ReactNode>(null);
  const videos = byVideo(person.tracks);
  const manualIds = new Set(person.manualVideos.map(({ id }) => id));
  const trackedIds = new Set(videos.map(({ video }) => video.id));
  const manualOnly = person.manualVideos.filter(({ id }) => !trackedIds.has(id));
  const label = personLabel(person);

  /** 고치는 동작을 하나씩 실행한다. 결과로 이 인물이 없어지면 옮겨 갈 주소를 준다. */
  const change = useMutation({
    mutationFn: (run: () => Promise<{ notice: ReactNode; leaveTo?: string }>) => run(),
    onMutate: () => setNotice(null),
    onSuccess: async (result) => {
      setSelection(NOTHING);
      setNotice(result.notice);
      if (result.leaveTo) void navigate(result.leaveTo, { replace: true });
      await invalidatePeople(client, result.leaveTo ? person.id : undefined);
    },
  });
  const busy = change.isPending;

  const toggle = (kind: Selection['kind'], id: number) =>
    setSelection((prev) => {
      const ids = new Set(prev.kind === kind ? prev.ids : []);
      if (!ids.delete(id)) ids.add(id);
      return { kind, ids };
    });

  const merge = (other: Person) => {
    if (!window.confirm(mergeQuestion(person, other))) return;
    setPicking(null);
    change.mutate(async () => {
      await api.mergePeople(person.id, [other.id]);
      return { notice: `${personLabel(other)}을(를) 합쳤습니다.` };
    });
  };

  const move = (target: Person | null) => {
    const { ids } = selection;
    const all = !manualIds.size && ids.size === videos.length;
    // 모두 옮기면 이 인물이 없어지므로 합치기와 같다.
    if (target && all && !window.confirm(mergeQuestion(target, person))) return;
    const trackIds = person.tracks.filter(({ video }) => ids.has(video.id)).map(({ id }) => id);
    change.mutate(async () => {
      const receiver = await api.moveTracks(person.id, trackIds, target?.id ?? null);
      const link = <Link to={`/people/${receiver.id}`}>{personLabel(receiver)}</Link>;
      return {
        notice: <>영상 {ids.size.toLocaleString()}개를 {target ? '' : '새 인물 '}{link}(으)로 {target ? '옮겼습니다' : '나눴습니다'}.</>,
        ...(all && { leaveTo: `/people/${receiver.id}` }),
      };
    });
  };

  const setExcluded = (faceIds: number[], excluded: boolean) => {
    const lost = excluded ? emptiedTracks(person.tracks, new Set(faceIds)) : [];
    if (lost.length) {
      const names = [...new Set(lost.map(({ video }) => video.fileName))].join('\n');
      if (!window.confirm(`다음 영상에서는 함께 묶인 얼굴을 모두 빼게 되어 되돌릴 수 없습니다. 뺄까요?\n${names}`)) return;
    }
    change.mutate(async () => {
      const { changed } = await api.excludeFaces(faceIds, excluded);
      if (!excluded) return { notice: `얼굴 ${changed.toLocaleString()}개를 되돌렸습니다.` };
      return {
        notice: (
          <>
            얼굴 {changed.toLocaleString()}개를 뺐습니다.{' '}
            {!lost.length && <button onClick={() => setExcluded(faceIds, false)}>되돌리기</button>}
          </>
        ),
        ...(!manualIds.size && lost.length === person.tracks.length && { leaveTo: '/people' }),
      };
    });
  };

  const setCover = (faceId: number) =>
    change.mutate(async () => {
      await api.updatePerson(person.id, { coverFaceId: faceId });
      return { notice: '대표 얼굴을 바꿨습니다.' };
    });

  const [first] = selection.ids;
  return (
    <div className="people person">
      <PeopleLink />
      <header className="row">
        {person.cover && <FaceTile face={person.cover} />}
        <div className="stack">
          <Name person={person} />
          <div className="row">
            <span className="count">영상 {person.videoCount.toLocaleString()}개 · 얼굴 {person.faceCount.toLocaleString()}개</span>
            <MaskedBadge person={person} />
          </div>
          <div className="row">
            <Link to={`/?personId=${person.id}`}>영상 보기</Link>
            <button disabled={busy} onClick={() => setPicking('merge')}>다른 인물과 합치기</button>
          </div>
        </div>
      </header>
      <ErrorMessage error={change.error} />
      {notice && <p className="notice" role="status">{notice}</p>}

      {manualIds.size > 0 && <p className="hint">직접 지정은 영상 상세에서 해제할 수 있습니다. 얼굴을 옮기거나 빼도 직접 지정은 유지됩니다.</p>}
      {videos.length > 0 && <div className="edit-bar row" role="group" aria-label="고른 항목">
        {!selection.ids.size ? (
          <p className="hint">다른 사람의 영상이 섞였으면 영상을, 잘못 찾은 얼굴이 있으면 얼굴을 고르세요.</p>
        ) : selection.kind === 'videos' ? (
          <>
            <strong>영상 {selection.ids.size.toLocaleString()}개 선택</strong>
            <button disabled={busy || (!manualIds.size && selection.ids.size === videos.length)} onClick={() => move(null)}>새 인물로 나누기</button>
            <button disabled={busy} onClick={() => setPicking('move')}>다른 인물로 옮기기</button>
          </>
        ) : (
          <>
            <strong>얼굴 {selection.ids.size.toLocaleString()}개 선택</strong>
            <button disabled={busy} onClick={() => setExcluded([...selection.ids], true)}>얼굴 빼기</button>
            <button disabled={busy || selection.ids.size > 1} onClick={() => first !== undefined && setCover(first)}>대표 얼굴로 지정</button>
          </>
        )}
        {selection.ids.size > 0 && <button className="end" onClick={() => setSelection(NOTHING)}>선택 해제</button>}
      </div>}

      {manualOnly.map((video) => (
        <section key={video.id} aria-label={video.fileName}>
          <div className="row">
            <span className="file" title={video.path}>{video.fileName}</span>
            <span className="hint">직접 지정</span>
            <Link to={`/?video=${video.id}`}>영상 열기</Link>
          </div>
        </section>
      ))}
      {videos.map((item) => (
        <VideoFaces
          key={item.video.id}
          item={item}
          manual={manualIds.has(item.video.id)}
          coverId={person.cover?.id}
          videoSelected={selection.kind === 'videos' && selection.ids.has(item.video.id)}
          selectedFaces={selection.kind === 'faces' ? selection.ids : NOTHING.ids}
          onVideo={() => toggle('videos', item.video.id)}
          onFace={(id) => toggle('faces', id)}
        />
      ))}

      {picking && (
        <PersonPicker
          title={picking === 'merge' ? `${label}에 합칠 인물` : `영상 ${selection.ids.size.toLocaleString()}개를 받을 인물`}
          exceptId={person.id}
          mergeInto={picking === 'merge' ? person : undefined}
          onClose={() => setPicking(null)}
          onPick={(other) => {
            if (picking === 'merge') return merge(other);
            setPicking(null);
            move(other);
          }}
        />
      )}
    </div>
  );
}

function Name({ person }: { person: Person }) {
  const client = useQueryClient();
  const [name, setName] = useState<string | null>(null);
  const rename = useMutation({
    mutationFn: (value: string) => api.updatePerson(person.id, { name: value.trim() || null }),
    onSuccess: () => {
      setName(null);
      return invalidatePeople(client);
    },
  });
  if (name === null) {
    return (
      <div className="row">
        <h1>{personLabel(person)}</h1>
        <button onClick={() => { rename.reset(); setName(person.name ?? ''); }}>{person.name === null ? '이름 짓기' : '이름 바꾸기'}</button>
      </div>
    );
  }
  return (
    <>
      <form
        className="row"
        onSubmit={(event) => { event.preventDefault(); rename.mutate(name); }}
        onKeyDown={(event) => { if (event.key === 'Escape' && !event.nativeEvent.isComposing) setName(null); }}
      >
        <input autoFocus aria-label="인물 이름" placeholder="이름" maxLength={50} value={name} onChange={(event) => setName(event.target.value)} />
        <button className="primary" disabled={rename.isPending || (!name.trim() && person.name === null)}>
          {!name.trim() && person.name !== null ? '이름 지우기' : '저장'}
        </button>
        <button type="button" onClick={() => setName(null)}>취소</button>
      </form>
      <ErrorMessage error={rename.error} />
    </>
  );
}

interface VideoFacesProps {
  item: PersonVideo;
  manual: boolean;
  coverId: number | undefined;
  videoSelected: boolean;
  selectedFaces: ReadonlySet<number>;
  onVideo: () => void;
  onFace: (id: number) => void;
}

function VideoFaces({ item: { video, tracks }, manual, coverId, videoSelected, selectedFaces, onVideo, onFace }: VideoFacesProps) {
  const [open, setOpen] = useState(false);
  const faces: FaceRef[] = tracks.flatMap((track) => track.faces).sort((a, b) => a.timeSec - b.timeSec || a.id - b.id);
  const shown = open ? faces : spread(faces, FOLDED_FACES);
  // 접어도 고른 얼굴이 있는지 알 수 있게 한다.
  const hiddenSelected = open ? 0 : faces.filter(({ id }) => selectedFaces.has(id)).length - shown.filter(({ id }) => selectedFaces.has(id)).length;
  return (
    <section aria-label={video.fileName} className={videoSelected ? 'selected' : undefined}>
      <div className="row">
        <label title={video.path}>
          <input type="checkbox" checked={videoSelected} onChange={onVideo} />
          <span className="file">{video.fileName}</span>
        </label>
        {manual && <span className="hint">직접 지정</span>}
        <Link to={`/?video=${video.id}`}>영상 열기</Link>
      </div>
      <div className="faces">
        {shown.map((face) => {
          const time = formatDuration(face.timeSec);
          return (
            <button key={face.id} className="face-button" aria-pressed={selectedFaces.has(face.id)} aria-label={`${time} 얼굴${face.id === coverId ? ', 대표' : ''}`} onClick={() => onFace(face.id)}>
              <FaceTile face={face} />
              <span>{time}{face.id === coverId && ' · 대표'}</span>
            </button>
          );
        })}
      </div>
      {faces.length > FOLDED_FACES && (
        <div className="row">
          <button aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '접기' : `얼굴 ${faces.length.toLocaleString()}개 모두 보기`}</button>
          {hiddenSelected > 0 && <span className="count">접힌 얼굴 {hiddenSelected.toLocaleString()}개도 골랐습니다.</span>}
        </div>
      )}
    </section>
  );
}
