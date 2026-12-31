import { useEffect, useEffectEvent } from 'react';

/** 입력란, 선택 목록, 모달 밖에서 Esc를 누르면 부른다. 그 안에서는 Esc가 각자의 동작을 한다. */
export function useEscape(run: () => void) {
  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
    // 모달은 자체 cancel 이벤트로 닫는다.
    if (event.target instanceof HTMLElement && event.target.closest('input:not([type=checkbox], [type=range]), select, dialog:modal')) return;
    run();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onEscape(event);
    document.addEventListener('keydown', listener);
    return () => document.removeEventListener('keydown', listener);
  }, []);
}
