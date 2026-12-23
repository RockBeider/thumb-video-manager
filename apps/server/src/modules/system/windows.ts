import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { join, parse } from 'node:path';
import { promisify } from 'node:util';
import trash from 'trash';
import { HttpError } from '../../core/errors.ts';

const execute = promisify(execFile);
const windows = process.env.SystemRoot ?? 'C:\\Windows';
const powershell = join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

async function runScript(script: string, path = '') {
  const { stdout } = await execute(powershell, [
    '-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference='Stop'; " + script,
  ], { windowsHide: true, timeout: 15000, env: { ...process.env, TVM_VIDEO_PATH: path } });
  return stdout.trim();
}

export async function launch(path: string, action: 'open' | 'reveal') {
  try {
    if (action === 'open') {
      // 파일 이름은 PowerShell 코드와 분리해 Windows 기본 연결 프로그램에 전달한다.
      await runScript(
        '$info = New-Object System.Diagnostics.ProcessStartInfo; ' +
        '$info.FileName = $env:TVM_VIDEO_PATH; $info.UseShellExecute = $true; ' +
        '[void][System.Diagnostics.Process]::Start($info)',
        path,
      );
    } else {
      // Explorer는 선택에 성공해도 종료 코드 1을 반환할 수 있다.
      await execute(join(windows, 'explorer.exe'), ['/select,', '"' + path + '"'], {
        windowsVerbatimArguments: true,
      }).catch((error) => { if (error.code !== 1) throw error; });
    }
  } catch {
    throw new HttpError(500, action === 'open' ? '기본 플레이어를 확인하세요.' : '탐색기를 열 수 없습니다.');
  }
}

export function createRecycleBin() {
  let drives: Promise<string[]> | undefined;
  return {
    async check(path: string) {
      if (process.platform !== 'win32' || !/^[a-z]:\\/i.test(path)) {
        throw new Error('로컬 Windows 드라이브에서만 휴지통을 사용할 수 있습니다.');
      }
      drives ??= runScript("[IO.DriveInfo]::GetDrives() | Where-Object DriveType -eq 'Fixed' | ForEach-Object Name")
        .then((output) => output.toLowerCase().split(/\r?\n/));
      if (!(await drives).includes(parse(path).root.toLowerCase()) ||
          (await realpath(path)).toLowerCase() !== path.toLowerCase()) {
        throw new Error('네트워크, 이동식 드라이브 또는 연결 경로는 휴지통 이동을 지원하지 않습니다.');
      }
    },
    async move(path: string) {
      // trash 10.1.1의 Windows 도우미는 휴지통 플래그가 없는 삭제를 중단한다.
      await trash(path, { glob: false });
    },
  };
}
