import type { MouseEvent } from 'react';
import { Link, useLocation } from 'react-router';
import { VideoThumb } from '../../components/VideoThumb.tsx';
import { withVideo } from '../library/query.ts';
import { faceCountOf, type PersonVideo } from './logic.ts';

interface Props {
  item: PersonVideo;
  open: boolean;
  selected: boolean;
  /** 이미 고른 영상이 있으면 카드를 눌러도 고른다. */
  selecting: boolean;
  onOpen: (id: number) => void;
  onSelect: (id: number) => void;
}

/** 영상 카드 한 장. 누르면 같은 화면에 상세가 열리고, 체크박스로 고른다. */
export function PersonVideoCard({ item, open, selected, selecting, onOpen, onSelect }: Props) {
  const { search } = useLocation();
  const { video, manual } = item;
  const faces = faceCountOf(item);
  // 얼굴이 없으면 옮길 것도 없다.
  const selectable = faces > 0;
  const onClick = (event: MouseEvent) => {
    // 새 탭으로 여는 동작은 브라우저에 맡긴다.
    if (event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    if (selecting && selectable) onSelect(video.id);
    else onOpen(video.id);
  };
  return (
    <li className={`video-card${selected ? ' selected' : ''}${open ? ' open' : ''}`}>
      <Link to={{ search: withVideo(new URLSearchParams(search), video.id).toString() }} title={video.path} aria-current={open || undefined} data-video={video.id} onClick={onClick}>
        <VideoThumb video={video} />
        <span className="file">{video.fileName}</span>
        <span className="hint">{[selectable && `얼굴 ${faces.toLocaleString()}개`, manual && '직접 지정'].filter(Boolean).join(' · ')}</span>
      </Link>
      {selectable && (
        <label className="video-check" title="영상 고르기">
          <input type="checkbox" aria-label={`${video.fileName} 고르기`} checked={selected} onChange={() => onSelect(video.id)} />
        </label>
      )}
    </li>
  );
}
