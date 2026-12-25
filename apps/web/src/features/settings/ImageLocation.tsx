import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api } from '../../api/client.ts';
import { queryKeys } from '../../api/queries.ts';

const MOVE_QUESTION = '이미지 저장 위치를 바꿀까요?\n지금 있는 이미지를 새 폴더로 복사한 뒤 이전 이미지를 지웁니다.\n원본 영상은 그대로 둡니다.';
const ABANDON_QUESTION = '이전 이미지를 옮기지 않고 저장 위치를 바꿀까요?\n커버와 미리보기, 얼굴 이미지를 다시 만들어야 하며, 직접 고른 커버는 자동 커버로 바뀝니다.\n드라이브를 다시 연결할 수 있다면 취소하고 연결하세요.';

/** 커버, 스프라이트, 얼굴 이미지를 저장할 폴더를 바꾼다. */
export function ImageLocation() {
  const [path, setPath] = useState('');
  const setup = useQuery({ queryKey: queryKeys.setup, queryFn: api.setup });
  const jobs = useQuery({ queryKey: queryKeys.jobs, queryFn: api.jobs });
  const latest = jobs.data?.find((job) => job.type === 'images');
  const moving = latest?.status === 'queued' || latest?.status === 'running';
  const available = setup.data?.imagesAvailable ?? true;
  const move = useMutation({
    mutationFn: (target: string) => api.moveImages({ path: target, ...(!available && { abandon: true }) }),
    onSuccess: () => setPath(''),
  });
  const busy = move.isPending || moving || !setup.data;
  const ask = (target: string) => {
    if (window.confirm(available ? MOVE_QUESTION : ABANDON_QUESTION)) move.mutate(target);
  };
  return (
    <section aria-label="이미지 저장 위치">
      <h2>이미지 저장 위치</h2>
      <p>커버, 장면 미리보기, 얼굴 이미지를 저장하는 폴더입니다. 영상 목록과 설정은 데이터 폴더에 그대로 둡니다.</p>
      {setup.data && (
        <div className="tool">
          <strong className="path">{setup.data.imageDir}</strong>
          <small>{setup.data.imageDirIsDefault ? '기본 위치(데이터 폴더)' : '직접 정한 위치'}</small>
          {!available && <p className="error" role="alert">이 폴더를 사용할 수 없습니다. 드라이브를 연결하거나 다른 위치로 바꾸세요.</p>}
        </div>
      )}
      <form className="row" onSubmit={(event) => { event.preventDefault(); ask(path.trim()); }}>
        <input aria-label="새 저장 폴더 경로" placeholder="새 폴더의 전체 경로" value={path} disabled={busy}
          onChange={(event) => { setPath(event.target.value); move.reset(); }} />
        <button className="primary" disabled={busy || !path.trim()}>{available ? '옮기기' : '위치 바꾸기'}</button>
      </form>
      <small>고른 폴더 안에 thumb-video-manager 폴더를 만들어 저장합니다.</small>
      {setup.data && !setup.data.imageDirIsDefault && (
        <button disabled={busy} onClick={() => ask('')}>기본 위치로 되돌리기</button>
      )}
      {moving && <p role="status">옮기는 중입니다. {latest.total !== null && `${latest.processed.toLocaleString()} / ${latest.total.toLocaleString()}`}</p>}
      {!moving && latest?.status === 'done' && <p role="status">{latest.message}</p>}
      {!moving && latest?.status === 'cancelled' && <p>옮기기를 취소했습니다. 이전 위치를 그대로 씁니다.</p>}
      {!moving && latest?.status === 'failed' && <p className="error" role="alert">옮기지 못해 이전 위치를 그대로 씁니다. {latest.error}</p>}
      {move.error && <p className="error" role="alert">{move.error.message}</p>}
    </section>
  );
}
