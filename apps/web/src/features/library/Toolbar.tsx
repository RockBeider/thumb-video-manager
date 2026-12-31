import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { Folder, VideoSort } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { GroupSelect } from '../../components/GroupSelect.tsx';
import { PersonSelect } from '../../components/PersonSelect.tsx';
import { parseId, type Filters } from './query.ts';
import type { ThumbSize } from './layout.ts';
import type { useLibraryView } from './useLibraryView.ts';

const SEARCH_DELAY_MS = 300;

type OnChange = (patch: Partial<Filters>, options?: { replace: boolean }) => void;

function SearchBox({ value, onChange }: { value: string; onChange: OnChange }) {
  const [text, setText] = useState(value);
  const [composing, setComposing] = useState(false);
  const applied = useRef(value);

  // 뒤로 가기나 조건 초기화로 주소가 바뀌면 입력란도 맞춘다.
  useEffect(() => {
    if (value === applied.current) return;
    applied.current = value;
    setText(value);
  }, [value]);

  const apply = useEffectEvent((search: string) => {
    applied.current = search;
    onChange({ search }, { replace: true });
  });
  useEffect(() => {
    const search = text.trim();
    if (composing || search === applied.current) return;
    const timer = setTimeout(() => apply(search), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, composing]);

  return (
    <input
      type="search"
      aria-label="파일 이름 검색"
      placeholder="파일 이름 검색"
      value={text}
      onChange={(event) => setText(event.target.value)}
      onCompositionStart={() => setComposing(true)}
      onCompositionEnd={() => setComposing(false)}
    />
  );
}

interface Props {
  view: ReturnType<typeof useLibraryView>;
  filters: Filters;
  folders: Folder[] | undefined;
  total: number | null;
  scanning: boolean;
  selecting: boolean;
  onChange: OnChange;
  onSelecting: (selecting: boolean) => void;
}

export function Toolbar({ view, filters, folders, total, scanning, selecting, onChange, onSelecting }: Props) {
  const scan = useMutation({
    mutationFn: async () => {
      // 작업 대기열이 순서대로 실행하므로 스캔이 끝나기를 기다리지 않는다.
      await api.scan();
      await api.generate();
    },
  });
  const { folderId, groupId, status, sort, order } = filters;
  const knownFolder = folderId === null || !folders || folders.some((folder) => folder.id === folderId);

  return (
    <>
      <header className="page-head">
        <h1>영상</h1>
        <span className="total" role="status">{total !== null && `${total.toLocaleString()}개`}</span>
        <div className="end">
          <button aria-pressed={selecting} disabled={!total && !selecting} onClick={() => onSelecting(!selecting)}>
            선택
          </button>
          {/* 스캔 중에 다시 누르면 먼저 대기하던 생성 작업과 합쳐져 새 영상의 커버가 빠질 수 있다. */}
          <button className="primary" disabled={!folders?.length || scanning || scan.isPending} onClick={() => scan.mutate()}>
            {scanning ? '스캔 중' : '스캔'}
          </button>
        </div>
      </header>
      <div className="toolbar" role="search">
        <SearchBox value={filters.search} onChange={onChange} />
        <select aria-label="폴더" value={folderId ?? ''} onChange={(event) => onChange({ folderId: parseId(event.target.value) })}>
          <option value="">모든 폴더</option>
          {folders?.map((folder) => (
            <option key={folder.id} value={folder.id}>
              {folder.path}
            </option>
          ))}
          {!knownFolder && <option value={folderId}>제거된 폴더</option>}
        </select>
        {(!view.grouped || groupId !== null) && (
          <GroupSelect value={groupId} onChange={(value) => onChange({ groupId: value })} />
        )}
        <PersonSelect value={filters.personId} onChange={(personId) => onChange({ personId })} />
        <select
          aria-label="상태"
          value={status ?? ''}
          onChange={(event) => onChange({ status: (event.target.value || null) as Filters['status'] })}
        >
          <option value="">모든 상태</option>
          <option value="ok">정상</option>
          <option value="error">읽기 실패</option>
          <option value="missing">사라진 영상</option>
        </select>
        <div className="sort">
          <select
            aria-label="정렬 기준"
            value={sort}
            onChange={(event) => {
              const next = event.target.value as VideoSort;
              onChange({ sort: next, order: next === 'fileName' ? 'asc' : 'desc' });
            }}
          >
            <option value="addedAt">추가일</option>
            <option value="fileName">파일 이름</option>
            <option value="sizeBytes">용량</option>
            <option value="durationSec">길이</option>
          </select>
          <button onClick={() => onChange({ order: order === 'asc' ? 'desc' : 'asc' })}>
            {order === 'asc' ? '오름차순' : '내림차순'}
          </button>
        </div>
        <div className="view-options">
          <div role="group" aria-label="보기 방식">
            <button aria-pressed={!view.grouped} onClick={() => view.update({ grouped: false })}>영상별 보기</button>
            <button aria-pressed={view.grouped} onClick={() => {
              view.update({ grouped: true });
              if (groupId !== null) onChange({ groupId: null });
            }}>그룹별 보기</button>
          </div>
          {view.grouped && groupId !== null && (
            <button onClick={() => onChange({ groupId: null })}>그룹 목록으로</button>
          )}
          <label>
            썸네일 크기
            <select value={view.size} onChange={(event) => view.update({ size: event.target.value as ThumbSize })}>
              <option value="small">작게</option>
              <option value="medium">보통</option>
              <option value="large">크게</option>
            </select>
          </label>
        </div>
      </div>
      {scan.error && (
        <p className="notice" role="alert">
          스캔을 시작하지 못했습니다: {scan.error.message}
        </p>
      )}
    </>
  );
}
