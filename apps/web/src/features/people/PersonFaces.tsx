import { useState } from 'react';
import { FaceTile } from '../../components/FaceTile.tsx';
import { formatDuration } from '../../components/format.ts';
import { foldFaces, type PersonVideo } from './logic.ts';

/** 접었을 때 보여주는 얼굴 수 */
const FOLDED_FACES = 12;

interface Props {
  item: PersonVideo;
  coverId: number | undefined;
  selected: ReadonlySet<number>;
  onFace: (id: number) => void;
  onOpen: (id: number) => void;
}

/** 영상 하나에서 찾은 얼굴. 잘못 찾은 얼굴을 골라 빼거나 대표 얼굴을 정한다. */
export function PersonFaces({ item: { video, tracks }, coverId, selected, onFace, onOpen }: Props) {
  const [open, setOpen] = useState(false);
  const faces = tracks.flatMap((track) => track.faces).sort((a, b) => a.timeSec - b.timeSec || a.id - b.id);
  const shown = open ? faces : foldFaces(faces, FOLDED_FACES, (id) => id === coverId || selected.has(id));
  return (
    <li className="video-faces" aria-label={`${video.fileName} 얼굴`}>
      <div className="row">
        <button className="link file" data-video={video.id} title={video.path} onClick={() => onOpen(video.id)}>{video.fileName}</button>
        <span className="count">얼굴 {faces.length.toLocaleString()}개</span>
        {faces.length > FOLDED_FACES && (
          <button className="end" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '접기' : '모두 보기'}</button>
        )}
      </div>
      <div className="faces">
        {shown.map((face) => {
          const time = formatDuration(face.timeSec);
          return (
            <button key={face.id} className="face-button" aria-pressed={selected.has(face.id)} aria-label={`${time} 얼굴${face.id === coverId ? ', 대표' : ''}`} onClick={() => onFace(face.id)}>
              <FaceTile face={face} />
              <span>{time}{face.id === coverId && ' · 대표'}</span>
            </button>
          );
        })}
      </div>
    </li>
  );
}
