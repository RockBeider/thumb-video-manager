import { join } from 'node:path';
import { app, BrowserWindow, dialog, Menu, nativeTheme, session, shell, utilityProcess, type UtilityProcess, type WebContents } from 'electron';
import { API, FFMPEG_DOWNLOAD_URL, type Job } from '@tvm/shared';
import type { ServerMessage } from './messages.ts';

const TITLE = '영상 썸네일 관리';
const STOP_TIMEOUT_MS = 10_000;
const WINDOW = {
  title: TITLE,
  width: 1360,
  height: 900,
  minWidth: 640,
  minHeight: 480,
  autoHideMenuBar: true,
  webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
};

let server: UtilityProcess | null = null;
let origin = '';
let stopping = false;
/** 끝낼지 묻는 창이 떠 있는 동안 다시 묻지 않는다. */
let asking = false;

function fail(message: string): void {
  dialog.showErrorBox(TITLE, message);
  app.exit(1);
}

function stop(): void {
  if (stopping) return;
  stopping = true;
  if (!server) return app.exit(0);
  server.postMessage('stop');
  // 멈추지 않는 작업이 있어도 앱이 보이지 않게 남아 있지 않도록 한다.
  setTimeout(() => app.exit(0), STOP_TIMEOUT_MS);
}

async function activeJobs(): Promise<Job[]> {
  try {
    const response = await fetch(origin + API.jobs, { signal: AbortSignal.timeout(3000) });
    return ((await response.json()) as Job[]).filter(({ status }) => status === 'running' || status === 'queued');
  } catch {
    return [];
  }
}

async function askToStop(window: BrowserWindow): Promise<void> {
  if (asking || stopping) return;
  asking = true;
  const jobs = await activeJobs();
  if (jobs.length) {
    const { response } = await dialog.showMessageBox(window, {
      type: 'question',
      title: TITLE,
      message: '진행 중인 작업을 멈추고 끝낼까요?',
      detail: `${jobs.map(({ label }) => label).join('\n')}\n\n이미 끝난 부분은 남아 있어 다음에 이어서 할 수 있습니다.`,
      buttons: ['끝내기', '계속 작업'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (response !== 0) {
      asking = false;
      return;
    }
  }
  for (const each of BrowserWindow.getAllWindows()) each.hide();
  stop();
}

/** 마지막 창을 닫으면 서버도 끝낸다. */
function watchClose(window: BrowserWindow): void {
  window.on('close', (event) => {
    if (stopping || BrowserWindow.getAllWindows().length > 1) return;
    event.preventDefault();
    void askToStop(window);
  });
}

function guard(contents: WebContents): void {
  contents.setWindowOpenHandler(({ url }) => {
    if (url === FFMPEG_DOWNLOAD_URL) void shell.openExternal(url);
    return URL.parse(url)?.origin === origin ? { action: 'allow', overrideBrowserWindowOptions: WINDOW } : { action: 'deny' };
  });
  contents.on('will-navigate', (event) => {
    if (URL.parse(event.url)?.origin !== origin) event.preventDefault();
  });
}

function goBack(step: -1 | 1): void {
  const history = BrowserWindow.getFocusedWindow()?.webContents.navigationHistory;
  if (history?.canGoToOffset(step)) history.goToOffset(step);
}

const menu = Menu.buildFromTemplate([
  {
    label: '보기',
    submenu: [
      { label: '이전 화면', accelerator: 'Alt+Left', click: () => goBack(-1) },
      { label: '다음 화면', accelerator: 'Alt+Right', click: () => goBack(1) },
      { label: '새로고침', accelerator: 'F5', role: 'reload' },
      { type: 'separator' },
      { label: '확대', accelerator: 'Ctrl+=', role: 'zoomIn' },
      { label: '축소', accelerator: 'Ctrl+-', role: 'zoomOut' },
      { label: '원래 크기', accelerator: 'Ctrl+0', role: 'resetZoom' },
      { type: 'separator' },
      { label: '닫기', accelerator: 'Alt+F4', role: 'close' },
    ],
  },
]);

/** 서버가 준비되면 origin을 정하고 끝난다. */
function startServer(): Promise<void> {
  return new Promise((resolve, reject) => {
    let errors = '';
    const child = utilityProcess.fork(join(import.meta.dirname, 'server.js'), [], {
      serviceName: 'thumb-video-manager-server',
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, TVM_BUNDLED_MODELS: join(process.resourcesPath, 'models') },
    });
    server = child;
    child.stderr?.on('data', (chunk: Buffer) => {
      errors = (errors + chunk.toString()).slice(-1500);
    });
    child.on('message', (message: ServerMessage) => {
      if (message.type === 'failed') return reject(new Error(message.reason));
      origin = message.url;
      resolve();
    });
    child.on('exit', () => {
      server = null;
      const reason = `서버가 예기치 않게 끝났습니다. 앱을 다시 실행하세요.\n\n${errors}`.trim();
      // 준비되기 전이면 실행 실패다. 이유를 이미 받아 안내 창이 떠 있을 수 있으므로 여기서 앱을 끝내지 않는다.
      if (!origin) reject(new Error(reason));
      else if (stopping) app.exit(0);
      else fail(reason);
    });
  });
}

async function start(): Promise<void> {
  await app.whenReady();
  Menu.setApplicationMenu(menu);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
  try {
    await startServer();
  } catch (error) {
    return fail((error as Error).message);
  }
  const window = new BrowserWindow({ ...WINDOW, show: false, backgroundColor: nativeTheme.shouldUseDarkColors ? '#15171a' : '#f6f7f8' });
  window.once('ready-to-show', () => window.show());
  await window.loadURL(origin);
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows();
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('web-contents-created', (_event, contents) => guard(contents));
  app.on('browser-window-created', (_event, window) => {
    watchClose(window);
    // 마우스의 뒤로, 앞으로 버튼
    window.on('app-command', (_command, command) => {
      if (command === 'browser-backward') goBack(-1);
      if (command === 'browser-forward') goBack(1);
    });
  });
  // 보통은 창을 닫을 때 먼저 묻지만, 묻지 못하고 창이 사라져도 서버만 남지 않게 한다.
  app.on('window-all-closed', stop);
  // 최상위에서 기다리면 ready가 오지 않아 멈춘다.
  void start();
} else {
  app.quit();
}
