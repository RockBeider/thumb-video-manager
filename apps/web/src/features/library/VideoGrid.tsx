import { memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import { defaultRangeExtractor, useWindowVirtualizer } from '@tanstack/react-virtual';
import type { VideoItem } from '@tvm/shared';
import { formatBytes } from '../../components/format.ts';
import { VideoThumb } from '../../components/VideoThumb.tsx';
import { GAP, gridLayout, moveIndex, pagesForRows, readableError } from './layout.ts';

/** 위에 고정된 상단 메뉴에 카드가 가리지 않도록 비워 두는 높이 */
const TOPBAR_SPACE = 64;
/** 고르는 중에는 화면 아래에 선택 막대가 뜬다. */
const SELECTION_SPACE = 88;
/** 스크롤 막대를 끌어 지나치는 페이지는 요청하지 않도록 잠시 기다린다. */
const PAGE_DELAY_MS = 80;

export interface GridHandle {
  focus(index: number): void;
}

interface Props {
  size: number;
  ref: Ref<GridHandle>;
  total: number;
  itemAt: (index: number) => VideoItem | undefined;
  activeIndex: number;
  openId: number | null;
  /** 고른 영상 번호. 하나라도 있으면 카드를 눌러도 고른다. */
  selected: ReadonlySet<number>;
  onActive: (index: number) => void;
  onOpen: (id: number) => void;
  onSelect: (index: number, id: number, range: boolean) => void;
  onPages: (pages: number[]) => void;
}

export function VideoGrid({ ref, size, total, itemAt, activeIndex, openId, selected, onActive, onOpen, onSelect, onPages }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 0, top: 0 });
  const { columns, cardWidth, rowHeight } = gridLayout(box.width, size);
  const selecting = selected.size > 0;
  const bottomSpace = selecting ? SELECTION_SPACE : GAP;
  const rowCount = Math.ceil(total / columns);
  const active = Math.min(activeIndex, total - 1);
  const activeRow = Math.floor(active / columns);

  useLayoutEffect(() => {
    const measure = () => {
      const rect = root.current!.getBoundingClientRect();
      const next = { width: rect.width, top: Math.round(rect.top + window.scrollY) };
      setBox((prev) => (prev.width === next.width && prev.top === next.top ? prev : next));
    };
    measure();
    // 작업 표시줄이 나타나면 그리드의 시작 위치가 바뀌므로 문서 전체를 함께 본다.
    const observer = new ResizeObserver(measure);
    observer.observe(root.current!);
    observer.observe(document.body);
    return () => observer.disconnect();
  }, []);

  const virtualizer = useWindowVirtualizer<HTMLDivElement>({
    count: rowCount,
    estimateSize: () => rowHeight,
    overscan: 2,
    scrollMargin: box.top,
    scrollPaddingStart: TOPBAR_SPACE,
    scrollPaddingEnd: bottomSpace,
    // 초점이 있는 카드는 화면 밖으로 밀려나도 남겨 둔다. 사라지면 키보드 위치를 잃는다.
    rangeExtractor: (range) => [...new Set([...defaultRangeExtractor(range), activeRow])].filter((row) => row < rowCount).sort((a, b) => a - b),
  });
  const rows = virtualizer.getVirtualItems();

  const pendingFocus = useRef(false);

  // 상세 패널을 여닫아 열 수가 바뀌어도 보던 영상이 화면에 남도록 한다.
  const previous = useRef({ columns, rowHeight });
  useLayoutEffect(() => {
    const before = previous.current;
    if (before.columns === columns && before.rowHeight === rowHeight) return;
    previous.current = { columns, rowHeight };
    virtualizer.measure();
    const scrolled = (virtualizer.scrollOffset ?? 0) - box.top;
    if (scrolled <= 0) return;
    const visible = (index: number) => {
      const offset = Math.floor(index / before.columns) * before.rowHeight - scrolled;
      return offset > -before.rowHeight && offset < window.innerHeight;
    };
    // 뒤로 가기로 상세를 닫으면 브라우저가 스크롤을 먼저 되돌려 놓아 이전 열 수로 계산할 수 없다.
    // 이때는 초점이 목록에 있으므로 그 카드가 보이는지만 맞춘다.
    const focused = pendingFocus.current || root.current!.contains(document.activeElement);
    if (focused || visible(active)) virtualizer.scrollToIndex(activeRow, { align: 'auto' });
    else virtualizer.scrollToIndex(Math.floor((Math.floor(scrolled / before.rowHeight) * before.columns) / columns), { align: 'start' });
  });

  const pagesKey = pagesForRows(rows.map((row) => row.index), columns, total).join();
  useEffect(() => {
    const timer = setTimeout(() => onPages(pagesKey ? pagesKey.split(',').map(Number) : [0]), PAGE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [pagesKey, onPages]);

  // 옮겨 갈 카드가 아직 그려지지 않았을 수 있어, 그려진 뒤에 초점을 준다.
  useEffect(() => {
    if (!pendingFocus.current) return;
    const card = root.current!.querySelector<HTMLElement>(`[data-index="${active}"]`);
    if (!card) return;
    pendingFocus.current = false;
    card.focus({ preventScroll: true });
  });
  const focusIndex = (index: number) => {
    pendingFocus.current = true;
    onActive(index);
    virtualizer.scrollToIndex(Math.floor(index / columns), { align: 'auto' });
  };
  useImperativeHandle(ref, () => ({ focus: focusIndex }));

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const video = itemAt(active);
      if (video && !event.repeat) {
        if (selecting || event.key === ' ') onSelect(active, video.id, event.shiftKey);
        else onOpen(video.id);
      }
      return;
    }
    const pageRows = Math.max(1, Math.floor((window.innerHeight - TOPBAR_SPACE - bottomSpace) / rowHeight));
    const next = moveIndex(event.key, active, { columns, count: total, pageRows });
    if (next === null) return;
    event.preventDefault();
    focusIndex(next);
  };

  return (
    <div
      ref={root}
      className={`grid${selecting ? ' selecting' : ''}`}
      role="listbox"
      aria-multiselectable
      aria-label="영상 목록"
      style={{ height: Math.max(0, rowCount * rowHeight - GAP) }}
      onKeyDown={onKeyDown}
    >
      {/* 행으로 묶으면 열 수가 바뀔 때 카드가 다른 행으로 옮겨 가며 새로 만들어져 초점을 잃는다. */}
      {box.width > 0 &&
        rows.flatMap((row) =>
          Array.from({ length: Math.min(columns, total - row.index * columns) }, (_, column) => {
            const index = row.index * columns + column;
            const video = itemAt(index);
            return (
              <Card
                key={index}
                index={index}
                total={total}
                width={cardWidth}
                x={column * (cardWidth + GAP)}
                y={row.index * rowHeight}
                video={video}
                tabbable={index === active}
                open={video !== undefined && video.id === openId}
                selected={video !== undefined && selected.has(video.id)}
                selecting={selecting}
                onActive={onActive}
                onOpen={onOpen}
                onSelect={onSelect}
              />
            );
          }),
        )}
    </div>
  );
}

interface CardProps {
  index: number;
  total: number;
  width: number;
  x: number;
  y: number;
  video: VideoItem | undefined;
  tabbable: boolean;
  open: boolean;
  selected: boolean;
  selecting: boolean;
  onActive: (index: number) => void;
  onOpen: (id: number) => void;
  onSelect: Props['onSelect'];
}

const Card = memo(function Card({ index, total, width, x, y, video, tabbable, open, selected, selecting, onActive, onOpen, onSelect }: CardProps) {
  const problem = video && problemOf(video);
  return (
    <div
      className={`card${problem ? ' card-problem' : ''}`}
      role="option"
      aria-posinset={index + 1}
      aria-setsize={total}
      style={{ width, transform: `translate(${x}px, ${y}px)` }}
      data-index={index}
      tabIndex={tabbable ? 0 : -1}
      aria-selected={selected}
      aria-current={open || undefined}
      aria-busy={!video}
      onFocus={() => onActive(index)}
      onClick={(event) => {
        if (!video) return;
        // 탐색기처럼 Ctrl이나 Shift를 누른 채 눌러도 고르기 시작한다.
        if (selecting || event.shiftKey || event.ctrlKey || event.metaKey) onSelect(index, video.id, event.shiftKey);
        else onOpen(video.id);
      }}
    >
      {/* 화면 낭독기에는 카드의 선택 상태로 알린다. 키보드로는 스페이스로 고른다. */}
      {video && (
        <span
          className="card-check"
          aria-hidden="true"
          title="고르기 (Shift를 누르면 사이의 영상까지)"
          onClick={(event) => {
            event.stopPropagation();
            onSelect(index, video.id, event.shiftKey);
          }}
        />
      )}
      {video ? <VideoThumb key={video.id} video={video} /> : <div className="thumb" />}
      <div className="card-text">
        <div className="card-name" title={video?.fileName}>
          {video?.fileName ?? '불러오는 중'}
        </div>
        {video && (
          <div className="card-meta" title={problem ?? undefined}>
            {problem ?? `${video.width && video.height ? `${video.width}×${video.height}` : '해상도 모름'} · ${formatBytes(video.sizeBytes)}`}
          </div>
        )}
      </div>
    </div>
  );
});

export function problemOf(video: VideoItem): string | null {
  if (video.status === 'missing') return '사라진 영상: 파일을 찾을 수 없습니다.';
  if (video.status === 'error') return `읽기 실패: ${readableError(video.error)}`;
  return null;
}
