import { useRef, type MouseEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import type { ImageFace, ImagePeopleResult, ImageVideoMatch, ImageVideoResult } from '@tvm/shared';
import { FaceTile } from '../../components/FaceTile.tsx';
import { formatBytes, formatDuration } from '../../components/format.ts';
import { IMAGE_TYPES } from '../../components/image-file.ts';
import { personLabel } from '../../components/person.ts';
import { useEscape } from '../../components/useEscape.ts';
import { VideoThumb } from '../../components/VideoThumb.tsx';
import { DetailPanel } from '../library/DetailPanel.tsx';
import { nearestTile } from '../library/layout.ts';
import { withVideo } from '../library/query.ts';
import { useOpenVideo } from '../library/useOpenVideo.ts';
import { boxStyle, percent, searchedText, splitMatches } from './logic.ts';
import { useImageDrop, useSearchImage } from './useSearchImage.ts';
import './search.css';

export function SearchPage() {
  const { image, videos, people, problem, choose, clear } = useSearchImage();
  const dragging = useImageDrop(choose);
  const fileInput = useRef<HTMLInputElement>(null);
  const { openId, open, close } = useOpenVideo((id) => document.querySelector<HTMLElement>(`.search [data-video="${id}"]`)?.focus());
  useEscape(close);
  const pick = () => fileInput.current!.click();

  return (
    <div className={dragging ? 'search dragging' : 'search'}>
      <header className="page-head">
        <h1>이미지 찾기</h1>
        {image && (
          <div className="end">
            <button onClick={pick}>다른 이미지 고르기</button>
            <button onClick={() => { close(); clear(); }}>지우기</button>
          </div>
        )}
      </header>
      <input
        ref={fileInput}
        type="file"
        hidden
        accept={IMAGE_TYPES.join()}
        onChange={(event) => {
          const file = event.target.files?.[0] ?? null;
          // 같은 파일을 다시 골라도 이벤트가 발생하도록 비운다.
          event.target.value = '';
          choose(file);
        }}
      />
      {problem && <p className="error" role="alert">{problem}</p>}
      {!image ? (
        <div className="drop">
          <h2>이미지로 영상과 인물을 찾습니다</h2>
          <p className="hint">이미지를 여기에 끌어다 놓거나 Ctrl+V로 붙여넣으세요.</p>
          <button className="primary" onClick={pick}>이미지 고르기</button>
          <p className="hint">JPEG, PNG, WebP, 20MB까지. 이미지는 저장하지 않습니다.</p>
        </div>
      ) : (
        <div className={openId === null ? 'split' : 'split with-detail'}>
          <div className="search-body">
            <figure className="query">
              <div className="query-image">
                <img src={image.url} alt="찾을 이미지" />
                {people.data?.faces.map(({ box }, i) => (
                  <span key={i} className="face-box" style={boxStyle(box)} aria-hidden="true"><b>{i + 1}</b></span>
                ))}
              </div>
            </figure>
            <div className="results">
              <section aria-label="영상">
                <h2>영상</h2>
                <Status query={videos} pending="같은 장면이 있는 영상을 찾는 중입니다. 앱을 켠 뒤 처음 찾을 때는 미리보기를 읽느라 조금 걸립니다." />
                {videos.data && <Videos result={videos.data} openId={openId} onOpen={open} />}
              </section>
              <section aria-label="인물">
                <h2>인물</h2>
                <Status query={people} pending="얼굴을 찾는 중입니다. 얼굴 인식 모델이 없으면 먼저 내려받습니다(약 49MB)." />
                {people.data && <People result={people.data} />}
              </section>
            </div>
          </div>
          {openId !== null && (
            <div className="library detail-slot">
              <DetailPanel id={openId} initial={videos.data?.matches.find(({ video }) => video.id === openId)?.video} onClose={close} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Status({ query, pending }: { query: { isPending: boolean; error: Error | null; refetch: () => unknown }; pending: string }): ReactNode {
  if (query.error) {
    return (
      <div className="error" role="alert">
        <span>{query.error.message}</span> <button onClick={() => void query.refetch()}>다시 시도</button>
      </div>
    );
  }
  return query.isPending && <p className="hint" role="status">{pending}</p>;
}

interface VideosProps {
  result: ImageVideoResult;
  openId: number | null;
  onOpen: (id: number) => void;
}

function Videos({ result, openId, onOpen }: VideosProps) {
  const { found, similar } = splitMatches(result);
  const cards = (matches: ImageVideoMatch[]) => (
    <ul className="video-results">
      {matches.map((match) => <VideoCard key={match.video.id} match={match} open={match.video.id === openId} onOpen={onOpen} />)}
    </ul>
  );
  return (
    <>
      <p className="hint">{searchedText(result)}</p>
      {found.length > 0 ? (
        <>
          <h3>같은 장면이 있는 영상 {found.length.toLocaleString()}개</h3>
          {cards(found)}
        </>
      ) : (
        <p>확실히 같은 장면은 찾지 못했습니다. 영상마다 저장해 둔 장면하고만 비교하므로, 그 사이에 나온 장면은 놓칠 수 있습니다.</p>
      )}
      {similar.length > 0 && (
        <>
          <h3>비슷한 후보 {similar.length.toLocaleString()}개</h3>
          <p className="hint">다른 영상도 섞여 있습니다. 가장 닮은 장면을 이미지와 비교해 보세요.</p>
          {cards(similar)}
        </>
      )}
    </>
  );
}

function VideoCard({ match, open, onOpen }: { match: ImageVideoMatch; open: boolean; onOpen: (id: number) => void }) {
  const { search } = useLocation();
  const { video, kind, similarity, timeSec } = match;
  const sprite = video.assets?.sprite;
  const onClick = (event: MouseEvent) => {
    // 새 탭으로 여는 동작은 브라우저에 맡긴다.
    if (event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    onOpen(video.id);
  };
  return (
    <li className={open ? 'video-result open' : 'video-result'}>
      <Link
        to={{ pathname: '/', search: withVideo(new URLSearchParams(search), video.id).toString() }}
        title={video.path}
        aria-current={open || undefined}
        data-video={video.id}
        onClick={onClick}
      >
        <VideoThumb video={video} pinnedTile={sprite && timeSec !== null ? nearestTile(sprite.timesSec, timeSec) : null} />
        <span className="file">{video.fileName}</span>
        <span className="hint">
          {similarity !== null && timeSec !== null && `${formatDuration(timeSec)} 장면 ${percent(similarity)} 닮음 · `}
          {formatBytes(video.sizeBytes)}
        </span>
        {kind === 'duplicate' && <span className="badge">중복 묶음</span>}
      </Link>
    </li>
  );
}

function People({ result: { faces, hasPeople } }: { result: ImagePeopleResult }) {
  if (!faces.length) return <p>얼굴을 찾지 못했습니다. 얼굴이 작거나 흐리거나 옆으로 많이 돌아가면 찾지 못합니다.</p>;
  if (!hasPeople) {
    return <p>얼굴 {faces.length.toLocaleString()}개를 찾았지만 비교할 인물이 없습니다. <Link to="/people">인물</Link>에서 먼저 인물 분석을 실행하세요.</p>;
  }
  return (
    <ol className="face-results">
      {faces.map((face, i) => <Face key={i} number={i + 1} face={face} />)}
    </ol>
  );
}

function Face({ number, face: { masked, matches } }: { number: number; face: ImageFace }) {
  return (
    <li>
      <h3>얼굴 {number} {masked && <span className="badge">마스크</span>}</h3>
      {masked && matches.length > 0 && <p className="hint">마스크를 쓰면 다른 사람도 닮게 나오므로 직접 확인하세요.</p>}
      {matches.length ? (
        <ul className="person-results">
          {matches.map(({ person, similarity, likely }) => (
            <li key={person.id}>
              <Link to={`/people/${person.id}`}>
                {person.cover && <FaceTile face={person.cover} size={96} single />}
                <strong className={person.name === null ? 'unnamed' : undefined} title={personLabel(person)}>{personLabel(person)}</strong>
                <span className={likely ? 'badge likely' : 'badge'}>{likely ? '유력' : '후보'} {percent(similarity)}</span>
                <span className="hint">영상 {person.videoCount.toLocaleString()}개</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : <p>닮은 인물이 없습니다.</p>}
    </li>
  );
}
