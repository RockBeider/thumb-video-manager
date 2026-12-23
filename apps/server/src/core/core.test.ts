import assert from 'node:assert/strict';
import { get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { API, DEFAULT_SETTINGS } from '@tvm/shared';
import { transaction } from './db.ts';
import { createJobQueue } from './jobs.ts';
import { createTestApp } from './testing.ts';

test('작업은 순서대로 실행되고 실패해도 다음 작업이 이어진다', async () => {
  const jobs = createJobQueue();
  const order: string[] = [];
  jobs.enqueue('scan', 'a', async () => {
    await new Promise((r) => setTimeout(r, 10));
    order.push('a');
    throw new Error('실패');
  });
  jobs.enqueue('scan', 'b', async (ctx) => {
    order.push('b');
    ctx.progress({ processed: 1, total: 1 });
  });
  await jobs.idle();
  assert.deepEqual(order, ['a', 'b']);
  const [b, a] = jobs.list();
  assert.equal(a!.status, 'failed');
  assert.equal(a!.error, '실패');
  assert.equal(b!.status, 'done');
  assert.equal(b!.processed, 1);
});

test('같은 key의 작업은 중복 등록되지 않고, 취소하면 멈춘다', async () => {
  const jobs = createJobQueue();
  const run = (ctx: { signal: AbortSignal }) =>
    new Promise<void>((_, reject) => ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason)));
  const first = jobs.enqueue('scan', 'x', run, 'k');
  assert.equal(jobs.enqueue('scan', 'x', run, 'k').id, first.id);
  const queued = jobs.enqueue('scan', 'y', async () => assert.fail('실행되면 안 된다'));
  await new Promise((r) => setImmediate(r));
  assert.ok(jobs.cancel(queued.id));
  assert.ok(jobs.cancel(first.id));
  await jobs.idle();
  assert.deepEqual(jobs.list().map((j) => j.status), ['cancelled', 'cancelled']);
  assert.equal(jobs.cancel(first.id), false);
});

test('다른 호스트나 다른 웹사이트에서 온 요청은 거부한다', async (t) => {
  const { app } = await createTestApp(t);
  const status = async (headers: Record<string, string>) => (await app.inject({ url: API.folders, headers })).statusCode;
  assert.equal(await status({ host: '127.0.0.1:4870' }), 200);
  assert.equal(await status({ host: 'localhost:4870', origin: 'http://localhost:5173' }), 200);
  assert.equal(await status({ host: 'evil.example' }), 403);
  assert.equal(await status({ host: 'localhost:4870', origin: 'https://evil.example' }), 403);
  assert.equal(await status({ host: 'localhost:4870', origin: 'null' }), 403);
  assert.equal(await status({ host: 'localhost:4870', 'sec-fetch-site': 'cross-site' }), 403);
});

test('설정은 저장되고 알 수 없는 키는 무시한다', async (t) => {
  const { deps } = await createTestApp(t);
  assert.deepEqual(deps.settings.get(), DEFAULT_SETTINGS);
  deps.settings.update({ frameCount: 64, nope: 1 } as never);
  assert.deepEqual(deps.settings.get(), { ...DEFAULT_SETTINGS, frameCount: 64 });
});

test('트랜잭션은 실패하면 되돌린다', async (t) => {
  const { deps } = await createTestApp(t);
  assert.throws(() =>
    transaction(deps.db, () => {
      deps.db.prepare("INSERT INTO settings VALUES ('a', '1')").run();
      throw new Error('중단');
    }),
  );
  assert.equal(deps.db.prepare('SELECT COUNT(*) AS n FROM settings').get()!.n, 0);
});

test('작업 진행 상황을 SSE로 보내고, 연결이 남아 있어도 서버가 닫힌다', async (t) => {
  const { app, deps } = await createTestApp(t);
  await app.listen({ host: '127.0.0.1', port: 0 });
  const { port } = app.server.address() as AddressInfo;
  const received = new Promise<string>((resolve, reject) => {
    get({ host: '127.0.0.1', port, path: API.jobEvents }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (chunk: string) => {
        if (!text) deps.jobs.enqueue('scan', '시험', async () => {});
        text += chunk;
        if (text.includes('"status":"done"')) resolve(text);
      });
    }).on('error', reject);
  });
  assert.match(await received, /"label":"시험"/);
});
