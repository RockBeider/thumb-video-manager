import { useQuery } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router';
import { FFMPEG_DOWNLOAD_URL } from '@tvm/shared';
import { api } from '../api/client.ts';
import { queryKeys } from '../api/queries.ts';
import { missingTools } from '../components/setup.ts';

/** 영상을 처리할 수 없는 상태를 모든 화면에서 알린다. */
export function SetupNotice() {
  // 드라이브 연결과 ffmpeg 설치는 앱 밖에서 바뀌므로 창으로 돌아올 때마다 다시 확인한다.
  const { data } = useQuery({ queryKey: queryKeys.setup, queryFn: api.setup, staleTime: 0 });
  const inSettings = useLocation().pathname === '/settings';
  if (!data) return null;
  const missing = missingTools(data);
  return (
    <>
      {missing && (
        <div className="setup-notice" role="alert">
          <span>{missing} 실행 파일을 찾을 수 없어 영상을 처리할 수 없습니다.</span>
          <a href={FFMPEG_DOWNLOAD_URL} target="_blank" rel="noreferrer">ffmpeg 내려받기</a>
          {!inSettings && <Link to="/settings">설치 방법 보기</Link>}
        </div>
      )}
      {!data.imagesAvailable && (
        <div className="setup-notice" role="alert">
          <span>이미지 저장 폴더를 사용할 수 없습니다. 드라이브 연결을 확인하세요. ({data.imageDir})</span>
          {!inSettings && <Link to="/settings">저장 위치 바꾸기</Link>}
        </div>
      )}
    </>
  );
}
