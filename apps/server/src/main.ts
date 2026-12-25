import { createApp } from './app.ts';
import { defaultDataDir } from './core/paths.ts';

const port = Number(process.env.TVM_PORT ?? 24870);
const { app, deps } = await createApp({ dataDir: defaultDataDir() });
await app.listen({ host: '127.0.0.1', port });

console.log(`서버 주소: http://127.0.0.1:${port}`);
console.log(`데이터 폴더: ${deps.paths.dataDir}`);
console.log(`ffmpeg: ${deps.ffmpeg.locate('ffmpeg') ?? '찾지 못함'}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)));
}
