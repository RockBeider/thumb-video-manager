import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { Person } from '@tvm/shared';
import { api } from '../../api/client.ts';
import { queryKeys } from '../../api/queries.ts';
import { VideoThumb } from '../../components/VideoThumb.tsx';
import { ErrorMessage } from './parts.tsx';

/** 접었을 때 보여주는 영상 수 */
const FOLDED_VIDEOS = 6;
/** 서버가 한 번에 주는 최대 영상 수 */
const MAX_VIDEOS = 500;

/** 인물이 나온 영상. 화면에 가까워지면 불러오고, 그 전에는 자리만 잡아 둔다. */
export function PersonVideos({ person, showPath = false }: { person: Person; showPath?: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        setNear(true);
        observer.disconnect();
      },
      { rootMargin: '300px' },
    );
    observer.observe(root.current!);
    return () => observer.disconnect();
  }, []);

  const limit = open ? MAX_VIDEOS : FOLDED_VIDEOS;
  const { data, error } = useQuery({
    queryKey: [...queryKeys.videos, 'person', person.id, limit],
    queryFn: () => api.videos({ personId: person.id, sort: 'fileName', order: 'asc', limit }),
    enabled: near,
    placeholderData: keepPreviousData,
  });

  return (
    <div ref={root} className="person-videos">
      <ErrorMessage error={error} />
      <ul aria-label="나온 영상">
        {data?.items.map((video) => (
          <li key={video.id}>
            {/* 같은 탭에서 열면 건너뛴 제안을 잊는다. */}
            <Link to={`/?video=${video.id}`} target="_blank" title={video.path}>
              <VideoThumb video={video} />
              <span className="name">{video.fileName}</span>
              {showPath && <span className="path">{video.path}</span>}
            </Link>
          </li>
        ))}
        {!data && !error && Array.from({ length: Math.min(person.videoCount, FOLDED_VIDEOS) }, (_, i) => (
          <li key={i} className="waiting" aria-hidden="true"><div className="thumb" /><span>&nbsp;</span></li>
        ))}
      </ul>
      {data && data.total > FOLDED_VIDEOS && (
        <button aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '영상 접기' : `영상 ${data.total.toLocaleString()}개 모두 보기`}</button>
      )}
      {open && data && data.total > MAX_VIDEOS && (
        <p className="hint">
          앞의 {MAX_VIDEOS}개만 보여줍니다. <Link to={`/?personId=${person.id}`} target="_blank">영상 화면에서 모두 보기</Link>
        </p>
      )}
    </div>
  );
}
