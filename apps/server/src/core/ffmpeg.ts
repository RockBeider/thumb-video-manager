import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { Ffmpeg, RunResult, SettingsStore } from './contracts.ts';

type Tool = 'ffmpeg' | 'ffprobe';

function find(tool: Tool, configured: string): string | null {
  if (configured) return existsSync(configured) ? configured : null;
  const exe = process.platform === 'win32' ? `${tool}.exe` : tool;
  const dirs = [...(process.env.PATH ?? '').split(delimiter).filter(Boolean), join(homedir(), '.stash')];
  return dirs.map((dir) => join(dir, exe)).find((file) => existsSync(file)) ?? null;
}

export function createFfmpeg(settings: SettingsStore): Ffmpeg {
  let active = 0;
  const waiting: (() => void)[] = [];

  const acquire = async () => {
    while (active >= Math.max(1, settings.get().ffmpegConcurrency)) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    active++;
  };
  const release = () => {
    active--;
    waiting.shift()?.();
  };

  const locate = (tool: Tool) =>
    find(tool, tool === 'ffmpeg' ? settings.get().ffmpegPath : settings.get().ffprobePath);

  return {
    locate,
    async run(tool, args, { signal, timeoutMs = 120_000 } = {}) {
      const file = locate(tool);
      if (!file) throw new Error(`${tool} 실행 파일을 찾을 수 없습니다. 설정에서 경로를 지정하세요.`);
      await acquire();
      try {
        signal?.throwIfAborted();
        return await exec(file, args, timeoutMs, signal);
      } finally {
        release();
      }
    },
  };
}

function exec(file: string, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    const onAbort = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', onAbort, { once: true });
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-8192);
    });
    child.on('error', (error) => {
      cleanup();
      reject(error);
    });
    child.on('close', (code) => {
      cleanup();
      if (signal?.aborted) reject(signal.reason);
      else if (timedOut) reject(new Error(`시간 초과 (${timeoutMs}ms)`));
      else if (code !== 0) reject(new Error(stderr.trim() || `종료 코드 ${code}`));
      else resolve({ stdout: Buffer.concat(out), stderr });
    });
  });
}
