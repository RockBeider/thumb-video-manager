import { API } from '@tvm/shared';
import type { RegisterModule } from '../../core/contracts.ts';
import { notImplemented } from '../../core/errors.ts';

// T4 담당. 상세는 docs/tasks/T4-system.md
export const registerSystem: RegisterModule = (app, deps) => {
  const todo = () => {
    throw notImplemented('T4');
  };
  app.get(API.settings, () => deps.settings.get());
  app.patch(API.settings, todo);
  app.get(API.status, todo);
  app.post('/api/videos/:id/open', todo);
  app.post('/api/videos/:id/reveal', todo);
  app.post(API.trash, todo);
};
