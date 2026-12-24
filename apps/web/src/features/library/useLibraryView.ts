import { useState } from 'react';
import type { ThumbSize } from './layout.ts';

interface LibraryView {
  grouped: boolean;
  size: ThumbSize;
}

const KEY = 'tvm.library.view';

function loadView(): LibraryView {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return {
      grouped: saved.grouped === true,
      size: saved.size === 'small' || saved.size === 'large' ? saved.size : 'medium',
    };
  } catch {
    return { grouped: false, size: 'medium' };
  }
}

export function useLibraryView() {
  const [view, setView] = useState(loadView);
  const update = (patch: Partial<LibraryView>) => {
    const next = { ...view, ...patch };
    setView(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      // 브라우저가 저장을 차단해도 현재 화면에는 적용한다.
    }
  };
  return { ...view, update };
}
