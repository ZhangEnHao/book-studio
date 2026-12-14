/**
 * S3 协议侧：stats 事件的兼容约定。
 *
 * 这里测的是「两侧兼容」这条外部契约，不是内部实现：
 * 1) 新包发 t:'stats' → 调用方能在 result 之前看到它，并把载荷交给聚合器；
 * 2) 旧包不发 → 调用方照常拿到 result，不报错；
 * 3) 事件载荷缺失/畸形 → 聚合器跳过，任务仍然成功。
 *
 * 期望值全部手算。
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';

import { EngineClient } from '../host/engine/client.js';
import { createRunStats } from '../host/pipeline/stats.js';
import type { EngineEvent } from '../shared/contracts.js';

function startFakeEngine(
  handler: (request: Record<string, unknown>, write: (payload: unknown) => void) => void,
): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      let buffer = '';
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        const index = buffer.indexOf('\n');
        if (index === -1) return;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        let request: Record<string, unknown> = {};
        try {
          request = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }
        handler(request, (payload) => socket.write(`${JSON.stringify(payload)}\n`));
      });
      socket.on('error', () => undefined);
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({
        port,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

test('S3 协议：新包在 result 之前发 stats，调用方能看到并聚合', async () => {
  const server = await startFakeEngine((request, write) => {
    const id = request.id as string;
    write({ id, t: 'stats', req: { ms: 120, sleepMs: 2000, status: 200, bytes: 512 } });
    write({ id, t: 'stats', req: { ms: 80, sleepMs: 2000, status: 200, bytes: 256 } });
    write({ id, t: 'result', data: { ok: true } });
  });
  try {
    const client = new EngineClient({ port: server.port, token: 't' });
    const stats = createRunStats();
    const seen: EngineEvent[] = [];
    for await (const event of client.stream('item.detail', {}, { onEvent: (e) => seen.push(e) })) {
      if ((event as { t: string }).t === 'stats') {
        stats.recordRequestStats((event as { req?: unknown }).req as never);
      }
    }
    const snapshot = stats.snapshot();
    assert.equal(snapshot.requests, 2);
    assert.equal(snapshot.requestMs, 200);
    assert.equal(snapshot.sleepMs, 4000);
    assert.equal(snapshot.bytes, 768);
    assert.deepEqual(snapshot.byStatus, { '200': 2 });
    assert.equal(seen.filter((e) => (e as { t: string }).t === 'stats').length, 2);
  } finally {
    await server.close();
  }
});

test('S3 协议：旧包不发 stats，调用方照常拿到 result', async () => {
  const server = await startFakeEngine((request, write) => {
    const id = request.id as string;
    write({ id, t: 'log', level: 'info', msg: '老包没这功能' });
    write({ id, t: 'result', data: { item: { id: '1' } } });
  });
  try {
    const client = new EngineClient({ port: server.port, token: 't' });
    const stats = createRunStats();
    const result = await client.call<{ item: { id: string } }>('item.detail', {});
    assert.equal(result.item.id, '1');
    assert.equal(stats.snapshot().requests, 0);
  } finally {
    await server.close();
  }
});

test('S3 协议：畸形 stats 载荷被跳过，任务仍成功', async () => {
  const server = await startFakeEngine((request, write) => {
    const id = request.id as string;
    write({ id, t: 'stats', req: 'not-an-object' });
    write({ id, t: 'stats' });
    write({ id, t: 'stats', req: { status: 'x' } });
    write({ id, t: 'result', data: { ok: true } });
  });
  try {
    const client = new EngineClient({ port: server.port, token: 't' });
    const stats = createRunStats();
    await client.call('item.detail', {}, {
      onEvent: (event) => {
        if ((event as { t: string }).t === 'stats') {
          stats.recordRequestStats((event as { req?: unknown }).req as never);
        }
      },
    });
    assert.equal(stats.snapshot().requests, 0);
  } finally {
    await server.close();
  }
});
