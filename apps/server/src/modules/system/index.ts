import { API, type ImageLocation, type SetupStatus } from '@tvm/shared';
import type { RegisterModule } from '../../core/contracts.ts';
import { deleteDuplicates } from './delete.ts';
import { imageStatus, moveImages } from './images.ts';
import { systemStatus, updateSettings } from './settings.ts';
import { openVideo, trashVideos } from './videos.ts';

export const registerSystem: RegisterModule = (app, deps) => {
  app.get(API.settings, () => deps.settings.get());
  app.patch(API.settings, (request) => updateSettings(deps, request.body));
  app.get(API.status, () => systemStatus(deps));
  app.get(API.setup, async (): Promise<SetupStatus> => ({
    ffmpeg: deps.ffmpeg.locate('ffmpeg') !== null,
    ffprobe: deps.ffmpeg.locate('ffprobe') !== null,
    ...(await imageStatus(deps)),
  }));
  app.post<{ Body: ImageLocation }>(
    API.imageLocation,
    {
      schema: {
        body: { type: 'object', properties: { path: { type: 'string' }, abandon: { type: 'boolean' } }, required: ['path'], additionalProperties: false },
      },
    },
    (request) => moveImages(deps, request.body),
  );
  for (const action of ['open', 'reveal'] as const) {
    app.post<{ Params: { id: string } }>('/api/videos/:id/' + action, (request) =>
      openVideo(deps, request.params.id, action));
  }
  app.post(API.trash, (request) => trashVideos(deps, request.body));
  app.post(API.deleteDuplicates, (request) => deleteDuplicates(deps, request.body));
};
