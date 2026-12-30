/**
 * 引擎连接被重置时，工作台进程不能崩（2026-12-30 11:19 pnpm start ECONNRESET 回归）。
 *
 * readline 会把底层 socket 的 ECONNRESET 再发一次到 Interface 实例；
 * 没监听 Interface 的 error 就会抛成未捕获异常，整个工作台直接退出。
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';

import { EngineClient, EngineError } from '../host/engine/client.js';

test('引擎 socket 突然重置时只抛 EngineError，不让工作台进程崩溃', async () => {
  const server = net.createServer((socket) => {
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const client = new EngineClient({ port: address.port, token: 'tok' });
  try {
    await assert.rejects(
      client.call('hello', {}, { idleTimeoutMs: 3000 }),
      (error: unknown) => error instanceof EngineError,
    );
  } finally {
    client.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
