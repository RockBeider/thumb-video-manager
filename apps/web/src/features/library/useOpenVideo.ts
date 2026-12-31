import { useCallback, useEffect, useEffectEvent, useRef } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { parseId, withVideo } from './query.ts';

/** 라우터는 화면 갱신을 늦출 수 있다. 연달아 바꿀 때 앞의 변경을 지우지 않도록 실제 주소를 기준으로 삼는다. */
export const currentParams = () => new URLSearchParams(window.location.search);

/** 상세를 연 영상을 현재 화면의 주소에 둔다. onClosed는 뒤로 가기로 닫힌 때에도 부른다. */
export function useOpenVideo(onClosed: (id: number) => void) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const openId = parseId(params.get('video'));

  // 상세를 열면 방문 기록을 하나 남겨 뒤로 가기로 닫을 수 있게 한다.
  // 목록에서 연 직후라면 닫을 때 그 기록으로 돌아가 중복이 쌓이지 않는다.
  const openVideo = useEffectEvent((id: number) => {
    const current = currentParams();
    const shown = parseId(current.get('video'));
    if (id === shown) return;
    if (shown === null) setParams(withVideo(current, id), { state: { openedFromList: true } });
    else setParams(withVideo(current, id), { replace: true, state: location.state });
  });
  const open = useCallback((id: number) => openVideo(id), []);

  const closing = useRef(false);
  const close = () => {
    if (openId === null || closing.current) return;
    closing.current = true;
    if ((location.state as { openedFromList?: boolean } | null)?.openedFromList) void navigate(-1);
    else setParams(withVideo(currentParams(), null), { replace: true });
  };

  const lastOpen = useRef(openId);
  const closed = useEffectEvent(onClosed);
  useEffect(() => {
    closing.current = false;
    if (openId === null && lastOpen.current !== null) closed(lastOpen.current);
    lastOpen.current = openId;
  }, [openId]);

  return { openId, open, close };
}
