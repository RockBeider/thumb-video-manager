import { API } from '@tvm/shared';
import type { CoreDeps, FrameHasher, RegisterModule } from '../../core/contracts.ts';
import { notImplemented } from '../../core/errors.ts';

// T3 담당. 상세는 docs/tasks/T3-dedupe.md
export function createFrameHasher(_core: CoreDeps): FrameHasher {
  return {
    // T3 완성 전에도 T2가 동작하도록 아무 일도 하지 않는다.
    saveFrameHashes() {},
  };
}

export const registerDedupe: RegisterModule = (app) => {
  const todo = () => {
    throw notImplemented('T3');
  };
  app.post(API.dedupe, todo);
  app.get(API.duplicates, todo);
  app.post('/api/duplicates/:id/ignore', todo);
};
