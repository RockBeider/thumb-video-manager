import { join } from 'node:path';
import { createApp } from '../../server/src/app.ts';
import { defaultDataDir } from '../../server/src/core/paths.ts';
import type { ServerMessage } from './messages.ts';

// Electron의 utilityProcess에서 실행된다. DB 조회가 동기 방식이라 창과 같은 프로세스에서는 화면이 멈출 수 있다.

const send = (message: ServerMessage) => process.parentPort.postMessage(message);
const port = Number(process.env.TVM_PORT ?? 24870);

function explain(error: unknown): string {
  const { code, message } = error as NodeJS.ErrnoException;
  if (code === 'EADDRINUSE') {
    return `포트 ${port}을(를) 다른 프로그램이 쓰고 있습니다.\n터미널에서 npm start로 실행한 서버가 있으면 끄고 다시 실행하세요.`;
  }
  if (code === 'EACCES') return `Windows가 포트 ${port}을(를) 막고 있습니다.\n환경 변수 TVM_PORT에 다른 번호를 지정하고 다시 실행하세요.`;
  return message;
}

async function start() {
  const { app } = await createApp({
    dataDir: defaultDataDir(),
    webDir: join(import.meta.dirname, 'web'),
    bundledModelsDir: process.env.TVM_BUNDLED_MODELS!,
  });
  process.parentPort.on('message', ({ data }) => {
    if (data === 'stop') void app.close().then(() => process.exit(0));
  });
  try {
    await app.listen({ host: '127.0.0.1', port });
  } catch (error) {
    await app.close();
    throw error;
  }
  send({ type: 'ready', url: `http://127.0.0.1:${port}` });
}

start().catch((error: unknown) => send({ type: 'failed', reason: explain(error) }));
