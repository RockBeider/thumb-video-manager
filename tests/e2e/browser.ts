import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

// 새 패키지 없이 설치된 Chrome을 DevTools 프로토콜로 제어한다.

const CANDIDATES = [
  process.env.TVM_CHROME,
  `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env['ProgramFiles(x86)']}\\Google\\Chrome\\Application\\chrome.exe`,
  `${process.env['ProgramFiles(x86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
];

const WAIT_MS = 15_000;

/** css에 맞는 요소 중 화면에 보이고 text를 포함하는 첫 요소 */
export interface Target {
  css: string;
  text?: string;
}

interface Message {
  id?: number;
  method?: string;
  params?: any;
  result?: any;
  error?: { message: string };
}

const describe = ({ css, text }: Target) => (text ? `${css} "${text}"` : css);

/** 페이지 안에서 실행된다. */
function locate({ css, text }: Target): HTMLElement | null {
  const visible = (element: HTMLElement) => element.getClientRects().length > 0;
  return [...document.querySelectorAll<HTMLElement>(css)].find((el) => visible(el) && (!text || el.innerText.includes(text))) ?? null;
}

export async function launchBrowser(workDir: string) {
  const exe = CANDIDATES.find((file) => file && existsSync(file));
  if (!exe) throw new Error('Chrome 또는 Edge가 필요합니다. TVM_CHROME에 실행 파일 경로를 지정하세요.');
  const profile = join(workDir, 'chrome');
  mkdirSync(profile);
  const child = spawn(
    exe,
    ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--window-size=1400,1000', 'about:blank'],
    { stdio: 'ignore' },
  );
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));

  const portFile = join(profile, 'DevToolsActivePort');
  const deadline = Date.now() + WAIT_MS;
  let endpoint: string[] = [];
  while (endpoint.length < 2) {
    if (Date.now() > deadline) {
      child.kill();
      throw new Error('브라우저를 시작하지 못했습니다.');
    }
    await sleep(50);
    if (existsSync(portFile)) endpoint = readFileSync(portFile, 'utf8').split('\n').filter(Boolean);
  }

  const socket = new WebSocket(`ws://127.0.0.1:${endpoint[0]}${endpoint[1]}`);
  await new Promise<void>((resolve, reject) => {
    socket.onopen = () => resolve();
    socket.onerror = () => reject(new Error('브라우저에 연결하지 못했습니다.'));
  });

  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  /** 콘솔 오류, 처리되지 않은 예외, 실패한 응답 */
  const problems: string[] = [];
  let lastId = 0;
  let sessionId: string | undefined;

  socket.onmessage = ({ data }) => {
    const message = JSON.parse(String(data)) as Message;
    if (message.id !== undefined) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiter?.reject(new Error(message.error.message));
      else waiter?.resolve(message.result);
      return;
    }
    const { method, params } = message;
    if (method === 'Runtime.exceptionThrown') problems.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
      problems.push(params.args.map((arg: any) => arg.value ?? arg.description).join(' '));
    }
    if (method === 'Network.responseReceived' && params.response.status >= 400) {
      problems.push(`${params.response.status} ${params.response.url}`);
    }
  };
  socket.onclose = () => {
    for (const { reject } of pending.values()) reject(new Error('브라우저 연결이 끊겼습니다.'));
    pending.clear();
  };

  const send = (method: string, params: object = {}) =>
    new Promise<any>((resolve, reject) => {
      const id = ++lastId;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }));
    });

  const { targetInfos } = await send('Target.getTargets');
  const { targetId } = targetInfos.find((info: any) => info.type === 'page');
  ({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }));
  await Promise.all(['Page', 'Runtime', 'Network', 'DOM'].map((domain) => send(`${domain}.enable`)));

  /** 함수를 문자열로 옮겨 페이지에서 실행한다. 바깥 변수는 args로 넘겨야 한다. */
  async function evaluate<A extends unknown[], R>(fn: (...args: A) => R, ...args: A): Promise<Awaited<R>> {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression: `(() => { ${locate.toString()}; return (${fn.toString()})(...${JSON.stringify(args)}); })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  /** fn이 참으로 볼 값을 줄 때까지 기다려 그 값을 반환한다. */
  async function waitFor<T>(what: string, fn: () => Promise<T>, timeoutMs = WAIT_MS): Promise<NonNullable<T>> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const value = await fn();
      if (value) return value;
      if (Date.now() > end) throw new Error(`기다리다 시간 초과: ${what}`);
      await sleep(100);
    }
  }

  const find = (target: Target, timeoutMs?: number) =>
    waitFor(describe(target), () => evaluate((t: Target) => locate(t) !== null, target), timeoutMs);

  /** 누를 수 있는 상태가 되고 위치가 멈출 때까지 기다린 뒤 가운데 좌표를 구한다. */
  const pointOf = (target: Target, xRatio = 0.5) =>
    waitFor(`누를 수 있는 ${describe(target)}`, () =>
      evaluate(
        async (t: Target, ratio: number) => {
          const element = locate(t);
          if (!element || element.matches(':disabled, [aria-disabled="true"]')) return null;
          element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
          const before = element.getBoundingClientRect();
          await new Promise((resolve) => setTimeout(resolve, 50));
          const box = element.getBoundingClientRect();
          if (box.x !== before.x || box.y !== before.y) return null;
          const point = { x: box.x + box.width * ratio, y: box.y + box.height / 2 };
          // 다른 요소에 가려져 있으면 실제 사용자도 누를 수 없다.
          const top = document.elementFromPoint(point.x, point.y);
          return top && (element.contains(top) || top.contains(element)) ? point : null;
        },
        target,
        xRatio,
      ),
    );

  const mouse = (type: string, point: { x: number; y: number }, extra: object = {}) =>
    send('Input.dispatchMouseEvent', { type, ...point, ...extra });

  const page = {
    problems,
    evaluate,
    waitFor,
    find,
    async goto(url: string) {
      await send('Page.navigate', { url });
    },
    async hover(target: Target, xRatio?: number) {
      await mouse('mouseMoved', await pointOf(target, xRatio));
    },
    async click(target: Target, { shift = false } = {}) {
      const point = await pointOf(target);
      const extra = { button: 'left', clickCount: 1, modifiers: shift ? 8 : 0 };
      await mouse('mouseMoved', point);
      await mouse('mousePressed', point, extra);
      await mouse('mouseReleased', point, extra);
    },
    /** 초점이 있는 요소에서 키를 누른다. text는 글자가 나오는 키에만 준다. */
    async press(key: string, text?: string) {
      const code = { Escape: 27, Enter: 13, ' ': 32, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 }[key];
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key, windowsVirtualKeyCode: code, ...(text && { text }) });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, windowsVirtualKeyCode: code });
    },
    /** 입력란의 내용을 지우고 새로 입력한다. */
    async fill(target: Target, text: string) {
      await page.click(target);
      await evaluate((t: Target) => (locate(t) as HTMLInputElement).select(), target);
      await send('Input.insertText', { text });
    },
    /** 비어 있는 입력란에 한글 입력기처럼 글자를 조합해 넣는다. syllables는 글자마다 조합되는 순서다. */
    async compose(target: Target, syllables: string[][]) {
      await page.click(target);
      for (const steps of syllables) {
        for (const text of steps) {
          await send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
          await sleep(50);
        }
        await send('Input.insertText', { text: steps.at(-1) });
      }
    },
    /** 숨겨진 파일 입력란에 파일을 고른다. */
    async chooseFile(css: string, file: string) {
      const { root } = await send('DOM.getDocument');
      const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: css });
      await send('DOM.setFileInputFiles', { nodeId, files: [file] });
    },
    /** 실패 원인을 볼 때 쓴다. */
    async screenshot(file: string) {
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(file, Buffer.from(data, 'base64'));
    },
    async close() {
      sessionId = undefined;
      send('Browser.close').catch(() => {});
      const timer = setTimeout(() => child.kill(), 5000);
      await exited;
      clearTimeout(timer);
      socket.close();
    },
  };
  return page;
}

export type Page = Awaited<ReturnType<typeof launchBrowser>>;
