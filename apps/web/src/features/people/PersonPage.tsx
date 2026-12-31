import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import type { Person, PersonDetail } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { invalidatePeople, personKey } from '../../api/queries.ts';
import { FaceTile } from '../../components/FaceTile.tsx';
import { personLabel } from '../../components/person.ts';
import { useEscape } from '../../components/useEscape.ts';
import { DetailPanel } from '../library/DetailPanel.tsx';
import { minCardWidth } from '../library/layout.ts';
import { useLibraryView } from '../library/useLibraryView.ts';
import { currentParams, useOpenVideo } from '../library/useOpenVideo.ts';
import { emptiedTracks, mergeQuestion, personVideos, type PersonVideoSort } from './logic.ts';
import { ErrorMessage, MaskedBadge } from './parts.tsx';
import { PersonFaces } from './PersonFaces.tsx';
import { PersonPicker } from './PersonPicker.tsx';
import { PersonVideoCard } from './PersonVideoCard.tsx';

/** 영상과 얼굴은 할 수 있는 일이 달라 한 번에 한 종류만 고른다. */
interface Selection {
  kind: 'videos' | 'faces';
  ids: ReadonlySet<number>;
}
const NOTHING: Selection = { kind: 'videos', ids: new Set() };

const SORTS: [PersonVideoSort, string][] = [['fileName', '파일 이름순'], ['mtimeMs', '최근 수정한 순'], ['faceCount', '얼굴 많은 순']];

/** 이 화면만 쓰는 주소 항목. 나머지는 인물 목록의 검색 조건이라 돌아갈 때 그대로 넘긴다. */
const OWN_PARAMS = ['video', 'tab', 'videoSort'];

function PeopleLink() {
  const params = new URLSearchParams(useLocation().search);
  for (const key of OWN_PARAMS) params.delete(key);
  return <Link className="back" to={{ pathname: '/people', search: params.toString() }}>← 인물 목록으로</Link>;
}

export function PersonPage() {
  const id = Number(useParams().id);
  const person = useQuery({ queryKey: personKey(id), queryFn: () => api.person(id), enabled: Number.isSafeInteger(id) });
  // 상세에서 마지막 영상을 빼면 인물이 없어진다. 이때는 이전 값 대신 오류를 보여준다.
  if (person.data && !person.isError) return <PersonView key={id} person={person.data} />;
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
  const location = useLocation();
  const [selection, setSelection] = useState(NOTHING);
  const [picking, setPicking] = useState<'merge' | 'move' | null>(null);
  const [notice, setNotice] = useState<ReactNode>(null);
  const [params, setParams] = useSearchParams();
  const sort = SORTS.find(([value]) => value === params.get('videoSort'))?.[0] ?? 'fileName';
  const tab: Selection['kind'] = params.get('tab') === 'faces' && person.faceCount > 0 ? 'faces' : 'videos';
  const { size } = useLibraryView();
  const videos = personVideos(person, sort);
  const card = (id: number) => document.querySelector<HTMLElement>(`.person [data-video="${id}"]`);
  const { openId, open, close } = useOpenVideo((id) => card(id)?.focus());
  // 상세가 열리면 목록이 좁아져 카드가 다른 줄로 옮겨 간다. 누른 카드를 놓치지 않게 따라간다.
  useEffect(() => {
    if (openId !== null) card(openId)?.scrollIntoView({ block: 'nearest' });
  }, [openId]);
  const setParam = (key: string, value: string | null) => {
    const next = currentParams();
    if (value === null) next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true, state: location.state });
  };
  const showTab = (next: Selection['kind']) => {
    setSelection(NOTHING);
    setParam('tab', next === 'faces' ? next : null);
  };
  /** 얼굴이 있어 옮길 수 있는 영상 수 */
  const movable = videos.filter(({ tracks }) => tracks.length > 0).length;
  const hasManual = person.manualVideos.length > 0;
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

  const toggle = (kind: Selection['kind'], id: number) => {
    // 고른 항목의 동작이 앞선 결과 문구 자리에 나온다.
    setNotice(null);
    if (!busy) change.reset();
    setSelection((prev) => {
      const ids = new Set(prev.kind === kind ? prev.ids : []);
      if (!ids.delete(id)) ids.add(id);
      return { kind, ids };
    });
  };
  const clear = () => setSelection(NOTHING);
  useEscape(() => (selection.ids.size ? clear() : close()));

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
    const all = !hasManual && ids.size === movable;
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
        ...(!hasManual && lost.length === person.tracks.length && { leaveTo: '/people' }),
      };
    });
  };

  const setCover = (faceId: number) =>
    change.mutate(async () => {
      await api.updatePerson(person.id, { coverFaceId: faceId });
      return { notice: '대표 얼굴을 바꿨습니다.' };
    });

  const [first] = selection.ids;
  const selectedManual = selection.kind === 'videos' && videos.some(({ video, manual }) => manual && selection.ids.has(video.id));
  return (
    <>
      <div className="people person">
        <PeopleLink />
        <header className="person-head">
          {person.cover && <FaceTile face={person.cover} size={112} single />}
          <div className="stack">
            <Name person={person} />
            <div className="row">
              <span className="count">영상 {person.videoCount.toLocaleString()}개 · 얼굴 {person.faceCount.toLocaleString()}개</span>
              <MaskedBadge person={person} />
            </div>
          </div>
          <div className="row">
            <Link className="button" to={`/?personId=${person.id}`}>영상 탭에서 보기</Link>
            <button disabled={busy} onClick={() => setPicking('merge')}>다른 인물과 합치기</button>
          </div>
        </header>
        <div className="tabs">
          <div role="group" aria-label="볼 내용">
            <button aria-pressed={tab === 'videos'} onClick={() => showTab('videos')}>영상 {videos.length.toLocaleString()}</button>
            <button aria-pressed={tab === 'faces'} disabled={!person.faceCount} onClick={() => showTab('faces')}>얼굴 {person.faceCount.toLocaleString()}</button>
          </div>
          <select aria-label="영상 정렬" value={sort} onChange={(event) => setParam('videoSort', event.target.value === 'fileName' ? null : event.target.value)}>
            {SORTS.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select>
        </div>
      </div>

      <div className={openId === null ? 'split' : 'split with-detail'}>
        <div className="people person person-body">
          {tab === 'videos' ? (
            <ul className={selection.ids.size ? 'video-grid selecting' : 'video-grid'} aria-label="나온 영상" style={{ '--card-min': `${minCardWidth(size, false)}px` } as CSSProperties}>
              {videos.map((item) => (
                <PersonVideoCard
                  key={item.video.id}
                  item={item}
                  open={item.video.id === openId}
                  selected={selection.kind === 'videos' && selection.ids.has(item.video.id)}
                  selecting={selection.ids.size > 0}
                  onOpen={open}
                  onSelect={(id) => toggle('videos', id)}
                />
              ))}
            </ul>
          ) : (
            <>
              <p className="hint">잘못 찾은 얼굴을 골라 빼거나, 하나를 골라 대표 얼굴로 지정하세요.</p>
              <ul className="face-list" aria-label="영상별 얼굴">
                {videos.filter(({ tracks }) => tracks.length > 0).map((item) => (
                  <PersonFaces
                    key={item.video.id}
                    item={item}
                    coverId={person.cover?.id}
                    selected={selection.kind === 'faces' ? selection.ids : NOTHING.ids}
                    onFace={(id) => toggle('faces', id)}
                    onOpen={open}
                  />
                ))}
              </ul>
            </>
          )}

          {/* 목록을 내려도 보이도록 화면 아래에 붙인다. 고를 때만 나와 목록을 밀지 않는다. */}
          <div className="action-area">
            <ErrorMessage error={change.error} />
            {notice && (
              <div className="notice row">
                <p role="status">{notice}</p>
                <button className="end" onClick={() => setNotice(null)}>닫기</button>
              </div>
            )}
            {selection.ids.size > 0 && (
              <div className="edit-bar row" role="group" aria-label="고른 항목">
                {selection.kind === 'videos' ? (
                  <>
                    <strong>영상 {selection.ids.size.toLocaleString()}개 선택</strong>
                    <button disabled={busy} onClick={() => setPicking('move')}>다른 인물로 옮기기</button>
                    <button disabled={busy || (!hasManual && selection.ids.size === movable)} onClick={() => move(null)}>새 인물로 나누기</button>
                  </>
                ) : (
                  <>
                    <strong>얼굴 {selection.ids.size.toLocaleString()}개 선택</strong>
                    <button disabled={busy} onClick={() => setExcluded([...selection.ids], true)}>얼굴 빼기</button>
                    <button disabled={busy || selection.ids.size > 1} onClick={() => first !== undefined && setCover(first)}>대표 얼굴로 지정</button>
                  </>
                )}
                <button className="end" onClick={clear}>선택 해제</button>
                {selectedManual && <p className="hint">직접 지정한 영상은 옮겨도 이 인물에 남습니다. 지정은 영상 상세에서 해제하세요.</p>}
              </div>
            )}
          </div>
        </div>
        {openId !== null && (
          <div className="library detail-slot">
            <DetailPanel id={openId} initial={videos.find(({ video }) => video.id === openId)?.video} onClose={close} />
          </div>
        )}
      </div>

      {picking && (
        <div className="people">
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
        </div>
      )}
    </>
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
