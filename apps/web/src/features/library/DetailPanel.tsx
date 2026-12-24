import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import type { Job, VideoItem } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { queryKeys } from '../../api/queries.ts';
import { formatBytes, formatDuration } from '../../components/format.ts';
import { VideoThumb } from '../../components/VideoThumb.tsx';
import { CoverEditor } from './CoverEditor.tsx';
import { hasFailures } from './jobs.ts';
import { nearestTile } from './layout.ts';
import { detailKey } from './useVideoPages.ts';
import { VideoGroups } from './VideoGroups.tsx';
import { problemOf } from './VideoGrid.tsx';
import { VideoPeople } from './VideoPeople.tsx';

/** library.css의 기준 너비와 같아야 한다. */
const narrowQuery = window.matchMedia('(max-width: 900px)');
const useNarrow = () =>
  useSyncExternalStore(
    (notify) => {
      narrowQuery.addEventListener('change', notify);
      return () => narrowQuery.removeEventListener('change', notify);
    },
    () => narrowQuery.matches,
  );

interface Props {
  id: number;
  /** 목록에 이미 있는 값. 상세를 받기 전까지 보여준다. */
  initial: VideoItem | undefined;
  onClose: () => void;
}

export function DetailPanel({ id, initial, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const narrow = useNarrow();
  const detail = useQuery({ queryKey: detailKey(id), queryFn: () => api.video(id), placeholderData: initial });
  const video = detail.data;

  // 좁은 창에서는 화면 전체를 덮으므로 뒤쪽 목록에 초점이 가지 않는 모달로 연다.
  useLayoutEffect(() => {
    const element = dialog.current!;
    if (narrow) element.showModal();
    else element.show();
    return () => element.close();
  }, [narrow]);

  useEffect(() => {
    dialog.current!.scrollTop = 0;
    title.current!.focus({ preventScroll: true });
  }, [id, narrow]);

  return (
    <dialog
      ref={dialog}
      className="detail"
      aria-labelledby="library-detail-title"
      onCancel={(event) => {
        // 파일 선택 창을 취소해도 cancel 이벤트가 올라온다.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
    >
      <div className="detail-head">
        <h2 id="library-detail-title" ref={title} tabIndex={-1}>
          {video?.fileName ?? '영상 정보'}
        </h2>
        <button onClick={onClose}>닫기</button>
      </div>
      {detail.error && (
        <p className="error" role="alert">
          {detail.error.message}
        </p>
      )}
      {detail.isPending && <p className="hint">영상 정보를 불러오는 중입니다.</p>}
      {video && <Detail key={id} video={video} />}
    </dialog>
  );
}

function Detail({ video }: { video: VideoItem }) {
  const problem = problemOf(video);
  const missing = video.status === 'missing';
  const launch = useMutation({ mutationFn: (action: 'open' | 'reveal') => (action === 'open' ? api.openVideo(video.id) : api.revealVideo(video.id)) });
  const preview = useRef<HTMLDivElement>(null);
  const [timeSec, setTimeSec] = useState<number | null>(null);
  const sprite = video.assets?.sprite;
  return (
    <>
      <div className="preview" ref={preview}>
        <VideoThumb video={video} pinnedTile={sprite && timeSec !== null ? nearestTile(sprite.timesSec, timeSec) : null} />
      </div>
      {problem && <p className="error">{problem}</p>}
      <div className="actions">
        <button className="primary" disabled={missing || launch.isPending} onClick={() => launch.mutate('open')}>
          기본 플레이어로 열기
        </button>
        <button disabled={missing || launch.isPending} onClick={() => launch.mutate('reveal')}>
          탐색기에서 보기
        </button>
      </div>
      {launch.error && (
        <p className="error" role="alert">
          {launch.error.message}
        </p>
      )}
      <VideoPeople
        video={video}
        timeSec={timeSec}
        onTime={(time) => {
          setTimeSec(time);
          if (time !== null) preview.current!.scrollIntoView({ block: 'nearest' });
        }}
      />
      <VideoGroups videoId={video.id} />
      <CoverEditor
        video={video}
        blocked={missing ? '파일이 없어 장면을 커버로 지정할 수 없습니다.' : problem ? '읽을 수 없는 영상이라 장면을 커버로 지정할 수 없습니다.' : null}
      />
      <Regenerate video={video} />
      <Info video={video} />
    </>
  );
}

const ACTIVE_TEXT: Partial<Record<Job['status'], string>> = {
  queued: '앞선 작업이 끝나면 시작합니다.',
  running: '다시 만드는 중입니다.',
};

function Regenerate({ video }: { video: VideoItem }) {
  const generate = useMutation({ mutationFn: () => api.generate({ videoIds: [video.id], force: true }) });
  const jobId = generate.data?.id;
  const { data: current } = useQuery({
    queryKey: queryKeys.jobs,
    queryFn: api.jobs,
    select: (jobs) => jobs.find((job) => job.id === jobId) ?? null,
  });
  const job = current ?? generate.data;
  const activeText = job && ACTIVE_TEXT[job.status];
  const failure = job && (job.status === 'failed' ? job.error : job.status === 'done' && hasFailures(job) ? job.message : null);
  const userCover = video.assets?.coverSource === 'frame' || video.assets?.coverSource === 'upload';

  return (
    <section>
      <div className="section-head">
        <h3>커버와 스프라이트</h3>
        <button disabled={video.status !== 'ok' || generate.isPending || activeText !== undefined} onClick={() => generate.mutate()}>
          다시 만들기
        </button>
      </div>
      <p className="hint" role="status">
        {activeText ??
          (job?.status === 'cancelled'
            ? '작업을 취소했습니다.'
            : job && !failure
              ? '다시 만들었습니다.'
              : userCover
                ? '직접 고른 커버는 다시 만들어도 바뀌지 않습니다. 추천 후보를 골라 바꿀 수 있습니다.'
                : '현재 설정으로 장면을 다시 뽑습니다.')}
      </p>
      {(generate.error ?? failure) && (
        <p className="error" role="alert">
          {generate.error?.message ?? failure}
        </p>
      )}
    </section>
  );
}

function Info({ video }: { video: VideoItem }) {
  const date = (ms: number) => new Date(ms).toLocaleString('ko-KR');
  const rows: [string, string | null][] = [
    ['길이', video.durationSec === null ? null : formatDuration(video.durationSec)],
    ['해상도', video.width && video.height ? `${video.width}×${video.height}` : null],
    ['용량', formatBytes(video.sizeBytes)],
    ['프레임', video.fps === null ? null : `${Number(video.fps.toFixed(3))} fps`],
    ['비트레이트', video.bitRate === null ? null : `${(video.bitRate / 1_000_000).toFixed(1)} Mbps`],
    ['코덱', [video.videoCodec, video.audioCodec].filter(Boolean).join(' / ') || null],
    ['수정일', date(video.mtimeMs)],
    ['추가일', date(video.addedAt)],
    ['경로', video.path],
  ];
  return (
    <section>
      <h3>영상 정보</h3>
      <dl>
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value ?? '-'}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
