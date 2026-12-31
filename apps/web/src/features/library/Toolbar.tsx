import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { Folder } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { FilterChips, FilterPanel } from './FilterPanel.tsx';
import { THUMB_SIZE } from './layout.ts';
import { panelFilters, SORT_OPTIONS, type Filters } from './query.ts';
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
  onChange: OnChange;
}

export function Toolbar({ view, filters, folders, total, scanning, onChange }: Props) {
  const [filtering, setFiltering] = useState(false);
  const scan = useMutation({
    mutationFn: async () => {
      // 작업 대기열이 순서대로 실행하므로 스캔이 끝나기를 기다리지 않는다.
      await api.scan();
      await api.generate();
    },
  });
  const active = panelFilters(filters).length;
  /** 그룹별 보기에서 그룹 하나를 연 상태 */
  const inGroup = view.grouped && filters.groupId !== null;

  return (
    <>
      <header className="page-head">
        <h1>영상</h1>
        <span className="total" role="status">{total !== null && `${total.toLocaleString()}개`}</span>
        <div className="end">
          {/* 스캔 중에 다시 누르면 먼저 대기하던 생성 작업과 합쳐져 새 영상의 커버가 빠질 수 있다. */}
          <button className="primary" disabled={!folders?.length || scanning || scan.isPending} onClick={() => scan.mutate()}>
            {scanning ? '스캔 중' : '스캔'}
          </button>
        </div>
      </header>
      <div className="toolbar" role="search">
        <SearchBox value={filters.search} onChange={onChange} />
        <button aria-expanded={filtering} onClick={() => setFiltering(!filtering)}>필터{active > 0 && ` ${active}`}</button>
        <select
          aria-label="정렬"
          value={`${filters.sort} ${filters.order}`}
          onChange={(event) => {
            const { sort, order } = SORT_OPTIONS[event.target.selectedIndex]!;
            onChange({ sort, order });
          }}
        >
          {SORT_OPTIONS.map(({ sort, order, label }) => <option key={label} value={`${sort} ${order}`}>{label}</option>)}
        </select>
        <div className="view-options">
          <label>
            크기
            <input
              type="range"
              aria-label="썸네일 크기"
              min={THUMB_SIZE.min}
              max={THUMB_SIZE.max}
              step={THUMB_SIZE.step}
              value={view.size}
              onChange={(event) => view.update({ size: event.target.valueAsNumber })}
            />
          </label>
          <div className="segments" role="group" aria-label="보기 방식">
            <button aria-pressed={!view.grouped} onClick={() => view.update({ grouped: false })}>영상별</button>
            <button aria-pressed={view.grouped} onClick={() => {
              view.update({ grouped: true });
              if (filters.groupId !== null) onChange({ groupId: null });
            }}>그룹별</button>
          </div>
        </div>
      </div>
      {filtering && <FilterPanel filters={filters} folders={folders} onChange={onChange} withGroup={!view.grouped || inGroup} />}
      {active > 0 && (
        <div className="chips" role="group" aria-label="적용한 필터">
          {inGroup && <button className="plain" onClick={() => onChange({ groupId: null })}>← 그룹 목록으로</button>}
          <FilterChips filters={filters} folders={folders} onChange={onChange} />
        </div>
      )}
      {scan.error && (
        <p className="notice" role="alert">
          스캔을 시작하지 못했습니다: {scan.error.message}
        </p>
      )}
    </>
  );
}
