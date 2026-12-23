import { API } from '@tvm/shared';
import type { CoreDeps, FrameExtractor, RegisterModule } from '../../core/contracts.ts';
import { notImplemented } from '../../core/errors.ts';

// T2 담당. 상세는 docs/tasks/T2-media.md
export function createFrameExtractor(_core: CoreDeps): FrameExtractor {
  return {
    async extractAt() {
      throw notImplemented('T2');
    },
  };
}

export const registerMedia: RegisterModule = (app) => {
  const todo = () => {
    throw notImplemented('T2');
  };
  app.post(API.generate, todo);
  app.get('/api/videos/:id/cover', todo);
  app.post('/api/videos/:id/cover', todo);
  app.put('/api/videos/:id/cover', todo);
  app.get('/api/videos/:id/cover-candidates', todo);
  app.get('/api/videos/:id/sprite', todo);
};
