import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import type { Folder } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { queryKeys } from '../../api/queries.ts';
import { DetailPanel } from './DetailPanel.tsx';
import { GroupGrid } from './GroupGrid.tsx';
import { useLibraryView } from './useLibraryView.ts';
import { summarizeJobs } from './jobs.ts';
import { applyFilters, isFiltered, parseFilters, parseId, toListQuery, withVideo, type Filters } from './query.ts';
import { SelectionBar } from './SelectionBar.tsx';
import { Toolbar } from './Toolbar.tsx';
import { fetchIds, useVideoPages } from './useVideoPages.ts';
import { VideoGrid, type GridHandle } from './VideoGrid.tsx';
import './library.css';

const NO_JOBS = summarizeJobs([]);

/** 라우터는 화면 갱신을 늦출 수 있다. 연달아 바꿀 때 앞의 변경을 지우지 않도록 실제 주소를 기준으로 삼는다. */
const currentParams = () => new URLSearchParams(window.location.search);

export function LibraryPage() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const filters = parseFilters(params);
  const view = useLibraryView();
  const overview = view.grouped && filters.groupId === null;
  const listQuery = toListQuery(filters);
  const listKey = JSON.stringify(listQuery);
  const openId = parseId(params.get('video'));

  const folders = useQuery({ queryKey: queryKeys.folders, queryFn: api.folders });
  const { data: jobs = NO_JOBS } = useQuery({ queryKey: queryKeys.jobs, queryFn: api.jobs, select: summarizeJobs });
  const [pages, setPages] = useState([0]);
  const list = useVideoPages(listQuery, pages, jobs);

  const grid = useRef<GridHandle>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [dismissed, setDismissed] = useState<string[]>([]);
  const problems = jobs.problems.filter(({ id }) => !dismissed.includes(id));

  const changeFilters = (patch: Partial<Filters>, options?: { replace: boolean }) => setParams(applyFilters(currentParams(), patch), options);

  // 조건을 바꿔 가며 모을 수 있도록 고른 영상은 조건이 바뀌어도 유지한다.
  const [selected, setSelected] = useState<ReadonlySet<number> | null>(null);
  /** Shift로 고를 때의 시작 위치 */
  const anchor = useRef<number | null>(null);
  const addRange = useMutation({
    mutationFn: ({ from, to }: { from: number; to: number }) => fetchIds(listQuery, from, to),
    onSuccess: (ids) => setSelected((prev) => prev && new Set([...prev, ...ids])),
  });
  const select = useEffectEvent((index: number, id: number, range: boolean) => {
    if (addRange.isPending || list.isStale) return;
    addRange.reset();
    const from = anchor.current;
    anchor.current = index;
    if (range && from !== null) return addRange.mutate({ from: Math.min(from, index), to: Math.max(from, index) });
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  });
  const onSelect = useCallback((index: number, id: number, range: boolean) => select(index, id, range), []);
  const clearSelection = () => {
    anchor.current = null;
    setSelected(new Set());
  };
  const setSelecting = (selecting: boolean) => {
    anchor.current = null;
    addRange.reset();
    setSelected(selecting ? new Set() : null);
    if (selecting) close();
  };

  // 조건이 바뀌면 처음부터 보여준다.
  const shownKey = useRef(listKey);
  useEffect(() => {
    if (shownKey.current === listKey) return;
    shownKey.current = listKey;
    anchor.current = null;
    setActiveIndex(0);
    setPages([0]);
    window.scrollTo(0, 0);
  }, [listKey]);

  const lastOpen = useRef(openId);

  // 상세를 열면 방문 기록을 하나 남겨 뒤로 가기로 닫을 수 있게 한다.
  // 목록에서 연 직후라면 닫을 때 그 기록으로 돌아가 중복이 쌓이지 않는다.
  const openVideo = useEffectEvent((id: number) => {
    const current = currentParams();
    const shown = parseId(current.get('video'));
    if (id === shown) return;
    lastOpen.current = id;
    if (shown === null) setParams(withVideo(current, id), { state: { openedFromList: true } });
    else setParams(withVideo(current, id), { replace: true, state: location.state });
  });
  const onOpen = useCallback((id: number) => openVideo(id), []);

  const closing = useRef(false);
  const close = () => {
    if (openId === null || closing.current) return;
    closing.current = true;
    if ((location.state as { openedFromList?: boolean } | null)?.openedFromList) void navigate(-1);
    else setParams(withVideo(currentParams(), null), { replace: true });
  };

  // 뒤로 가기로 닫은 경우에도 보던 카드로 초점을 돌려준다.
  const restoreFocus = useEffectEvent((id: number) => grid.current?.focus(list.find(id)?.index ?? activeIndex));
  useEffect(() => {
    closing.current = false;
    if (openId === null && lastOpen.current !== null) restoreFocus(lastOpen.current);
    lastOpen.current = openId;
  }, [openId]);

  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
    // 입력란과 선택 목록에서는 Esc가 각자의 동작을 한다. 모달은 자체 cancel 이벤트로 닫는다.
    if (event.target instanceof HTMLElement && event.target.closest('input, select, dialog:modal')) return;
    if (selected) setSelecting(false);
    else close();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onEscape(event);
    document.addEventListener('keydown', listener);
    return () => document.removeEventListener('keydown', listener);
  }, []);

  const initial = useMemo(() => (openId === null ? undefined : list.find(openId)?.video), [openId]);

  return (
    <div className="library">
      <Toolbar view={view} filters={filters} folders={folders.data} total={list.total} scanning={jobs.scanning} selecting={selected !== null} onChange={changeFilters} onSelecting={setSelecting} />
      {selected && (
        <SelectionBar
          selected={selected}
          total={list.total}
          loading={addRange.isPending || list.isStale}
          error={addRange.error}
          onSelectAll={() => list.total && addRange.mutate({ from: 0, to: list.total - 1 })}
          onClear={clearSelection}
          onExit={() => setSelecting(false)}
        />
      )}
      {folders.error && (
        <Notice text={`폴더 목록을 불러오지 못했습니다: ${folders.error.message}`} action="다시 시도" onAction={() => void folders.refetch()} />
      )}
      {list.error && <Notice text={`영상 목록을 불러오지 못했습니다: ${list.error.message}`} action="다시 시도" onAction={list.retry} />}
      {problems.map(({ id, text }) => (
        <Notice key={id} text={text} action="닫기" onAction={() => setDismissed((ids) => [...ids, id])} />
      ))}
      <div className={`content${openId !== null ? ' with-detail' : ''}${list.isStale ? ' stale' : ''}`}>
        {overview ? (
          <GroupGrid query={listQuery} size={view.size} onOpen={(groupId) => changeFilters({ groupId })} />
        ) : list.total ? (
          <VideoGrid
            ref={grid}
            size={view.size}
            total={list.total}
            itemAt={list.itemAt}
            activeIndex={activeIndex}
            openId={openId}
            selected={selected}
            onActive={setActiveIndex}
            onOpen={onOpen}
            onSelect={onSelect}
            onPages={setPages}
          />
        ) : list.total === 0 ? (
          <Empty filters={filters} folders={folders.data} scanning={jobs.scanning} onReset={() => changeFilters({ search: '', folderId: null, groupId: null, personId: null, status: null })} />
        ) : (
          !list.error && <p className="empty hint">영상 목록을 불러오는 중입니다.</p>
        )}
        {openId !== null && <DetailPanel id={openId} initial={initial} onClose={close} />}
      </div>
    </div>
  );
}

function Notice({ text, action, onAction }: { text: string; action: string; onAction: () => void }) {
  return (
    <div className="notice" role="alert">
      <span>{text}</span>
      <button onClick={onAction}>{action}</button>
    </div>
  );
}

interface EmptyProps {
  filters: Filters;
  folders: Folder[] | undefined;
  scanning: boolean;
  onReset: () => void;
}

function Empty({ filters, folders, scanning, onReset }: EmptyProps) {
  if (folders?.length === 0) {
    return (
      <div className="empty">
        <h2>등록된 폴더가 없습니다</h2>
        <p className="hint">영상이 있는 폴더를 등록한 뒤 스캔하세요.</p>
        <Link to="/settings">설정에서 폴더 등록하기</Link>
      </div>
    );
  }
  if (isFiltered(filters)) {
    return (
      <div className="empty">
        <h2>조건에 맞는 영상이 없습니다</h2>
        <button onClick={onReset}>조건 초기화</button>
      </div>
    );
  }
  if (scanning) {
    return (
      <div className="empty">
        <h2>폴더를 스캔하는 중입니다</h2>
        <p className="hint">찾은 영상이 곧 나타납니다.</p>
      </div>
    );
  }
  if (folders?.every((folder) => folder.lastScannedAt === null)) {
    return (
      <div className="empty">
        <h2>아직 스캔하지 않았습니다</h2>
        <p className="hint">위의 스캔 버튼을 누르면 영상을 찾고 커버를 만듭니다.</p>
      </div>
    );
  }
  return (
    <div className="empty">
      <h2>폴더에서 영상을 찾지 못했습니다</h2>
      <p className="hint">폴더 경로와 영상 확장자를 확인하세요.</p>
      <Link to="/settings">설정 확인하기</Link>
    </div>
  );
}
