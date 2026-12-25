import { cp, glob, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { build } from 'electron-builder';
import { rolldown } from 'rolldown';
import sharp from 'sharp';
import { DETECTOR, loadModel, MASK_CLASSIFIER, RECOGNIZER } from '../server/src/modules/people/models.ts';

// 설치 파일을 만든다. --dir을 주면 설치 파일 없이 실행할 수 있는 폴더(dist/installer/win-unpacked)까지만 만든다.

const here = import.meta.dirname;
const root = join(here, '../..');
const serverSrc = join(here, '../server/src');
const webDist = join(here, '../web/dist');
const dist = join(here, 'dist');
const appDir = join(dist, 'app');

/** 네이티브 파일이나 실행 파일이 있어 묶을 수 없는 패키지 */
const EXTERNAL = ['onnxruntime-node', 'sharp', 'trash'];

interface PackageJson {
  version: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}
const readPackage = async (dir: string) => JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as PackageJson;

async function bundle(): Promise<void> {
  const workers: string[] = [];
  for await (const file of glob('**/*-worker.ts', { cwd: serverSrc })) workers.push(join(serverSrc, file));
  const linked = new Set<string>();
  const output = await rolldown({
    input: {
      main: join(here, 'src/main.ts'),
      server: join(here, 'src/server.ts'),
      ...Object.fromEntries(workers.map((file) => [basename(file, '.ts'), file])),
    },
    platform: 'node',
    external: ['electron', ...EXTERNAL],
    plugins: [
      {
        name: 'worker-url',
        transform(code) {
          const next = code.replace(/new URL\('\.\/([\w-]+-worker)\.ts', import\.meta\.url\)/g, (_, name: string) => {
            linked.add(name);
            return `new URL('./${name}.js', import.meta.url)`;
          });
          return next === code ? null : next;
        },
      },
    ],
  });
  // 워커 주소는 import.meta.url 기준이므로 모든 결과가 한 폴더에 있어야 한다.
  await output.write({ dir: appDir, format: 'esm', entryFileNames: '[name].js', chunkFileNames: '[name]-[hash].js' });
  const missing = workers.map((file) => basename(file, '.ts')).filter((name) => !linked.has(name));
  if (missing.length) throw new Error(`워커를 만드는 코드를 찾지 못했습니다: ${missing.join(', ')}`);
}

/** Node가 찾는 순서대로 from에서 위로 올라가며 패키지를 찾는다. */
function findPackage(name: string, from: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    if (dir === dirname(dir)) return null;
  }
}

/** 묶지 않은 패키지와 그 의존성만 저장소의 폴더 구조 그대로 복사한다. */
async function copyPackages(): Promise<void> {
  const copied = new Set<string>();
  const copy = async (name: string, from: string, optional = false): Promise<void> => {
    const dir = findPackage(name, from);
    if (!dir) {
      // 다른 운영체제용 패키지는 설치되어 있지 않다.
      if (optional) return;
      throw new Error(`${name} 패키지를 찾을 수 없습니다. npm install을 먼저 실행하세요.`);
    }
    if (copied.has(dir)) return;
    copied.add(dir);
    await cp(dir, join(appDir, dir.slice(root.length)), { recursive: true, filter: (path) => !path.slice(dir.length).includes('node_modules') });
    const { dependencies = {}, optionalDependencies = {} } = await readPackage(dir);
    for (const dependency of Object.keys(dependencies)) await copy(dependency, dir, dependency in optionalDependencies);
    for (const dependency of Object.keys(optionalDependencies)) await copy(dependency, dir, true);
  };
  for (const name of EXTERNAL) await copy(name, serverSrc);
}

async function prepare(): Promise<void> {
  if (!existsSync(join(webDist, 'index.html'))) throw new Error('웹 화면이 없습니다. 저장소 폴더에서 npm run dist를 실행하세요.');
  await Promise.all([appDir, join(dist, 'installer')].map((dir) => rm(dir, { recursive: true, force: true })));
  await mkdir(appDir, { recursive: true });
  await bundle();
  await copyPackages();
  await cp(webDist, join(appDir, 'web'), { recursive: true });

  const { version } = await readPackage(here);
  const dependencies = Object.fromEntries(await Promise.all(EXTERNAL.map(async (name) => [name, (await readPackage(findPackage(name, serverSrc)!)).version])));
  await writeFile(
    join(appDir, 'package.json'),
    JSON.stringify({ name: 'thumb-video-manager-app', version, description: '영상 썸네일 관리', author: 'thumb-video-manager', type: 'module', main: 'main.js', dependencies }, null, 2),
  );

  // 한 번 받은 모델은 dist/models에 남겨 다음 빌드에서 다시 쓴다.
  for (const model of [DETECTOR, RECOGNIZER, MASK_CLASSIFIER]) await loadModel(join(dist, 'models'), model, AbortSignal.timeout(10 * 60_000));
  await sharp(join(here, 'icon.svg'), { density: 144 }).resize(512, 512).png().toFile(join(dist, 'icon.png'));
}

await prepare();
const files = await build({
  projectDir: here,
  config: { extends: join(here, 'electron-builder.yml'), electronVersion: (await readPackage(findPackage('electron', here)!)).version },
  publish: 'never',
  win: [process.argv.includes('--dir') ? 'dir' : 'nsis'],
  x64: true,
});
console.log(files.length ? `설치 파일: ${files.find((file) => file.endsWith('.exe'))}` : `실행 폴더: ${join(dist, 'installer', 'win-unpacked')}`);
