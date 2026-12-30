import { useId, useState } from 'react';
import { Link } from 'react-router';
import { FaceTile } from '../../components/FaceTile.tsx';
import { formatDuration } from '../../components/format.ts';
import { VideoThumb } from '../../components/VideoThumb.tsx';
import type { PersonVideo } from './logic.ts';

interface Props {
  item: PersonVideo;
  coverId: number | undefined;
  videoSelected: boolean;
  selectedFaces: ReadonlySet<number>;
  onVideo: () => void;
  onFace: (id: number) => void;
}

/** 영상 카드 한 장. 얼굴을 펼치면 카드가 있는 줄 아래에 한 줄 전체로 나온다. */
export function PersonVideoCard({ item: { video, tracks, manual }, coverId, videoSelected, selectedFaces, onVideo, onFace }: Props) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const faces = tracks.flatMap((track) => track.faces).sort((a, b) => a.timeSec - b.timeSec || a.id - b.id);
  const selected = faces.filter(({ id }) => selectedFaces.has(id)).length;
  return (
    <>
      <li className={videoSelected ? 'video-card selected' : 'video-card'}>
        <Link to={`/?video=${video.id}`} title={video.path}>
          <VideoThumb video={video} />
          <span className="file">{video.fileName}</span>
        </Link>
        {faces.length > 0 && (
          <label className="video-check" title="영상 고르기">
            <input type="checkbox" aria-label={`${video.fileName} 고르기`} checked={videoSelected} onChange={onVideo} />
          </label>
        )}
        <div className="row">
          {faces.length > 0 && (
            <button aria-expanded={open} aria-controls={open ? panelId : undefined} aria-label={`${video.fileName} 얼굴 ${faces.length.toLocaleString()}개${selected ? `, ${selected.toLocaleString()}개 선택` : ''}`} onClick={() => setOpen(!open)}>
              얼굴 {faces.length.toLocaleString()}개{selected > 0 && ` · ${selected.toLocaleString()}개 선택`}
            </button>
          )}
          {manual && <span className="hint">직접 지정</span>}
        </div>
      </li>
      {open && faces.length > 0 && (
        <li id={panelId} className="video-faces" aria-label={`${video.fileName} 얼굴`}>
          <div className="row">
            <strong className="file">{video.fileName}</strong>
            <button className="end" onClick={() => setOpen(false)}>접기</button>
          </div>
          <div className="faces">
            {faces.map((face) => {
              const time = formatDuration(face.timeSec);
              return (
                <button key={face.id} className="face-button" aria-pressed={selectedFaces.has(face.id)} aria-label={`${time} 얼굴${face.id === coverId ? ', 대표' : ''}`} onClick={() => onFace(face.id)}>
                  <FaceTile face={face} />
                  <span>{time}{face.id === coverId && ' · 대표'}</span>
                </button>
              );
            })}
          </div>
        </li>
      )}
    </>
  );
}
