/** HTTP API 按引擎路由全局功能（登录/识别/自检/凭据/新建任务）。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { ConfigStore } from '../host/config.js';
import { EventBus } from '../host/events.js';
import { LogBus } from '../host/logbus.js';
import { TaskManager } from '../host/jobs/manager.js';
import { startServer, type ServerHandle } from '../host/server/server.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_SCRIPT = path.join(HERE, 'helpers', 'multi-engine.mjs');
const realFetch: typeof fetch = globalThis.fetch.bind(globalThis);

async function call<T>(base: string, method: string, route: string, body?: unknown): Promise<T> {
  const response = await realFetch(`${base}${route}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = (await response.json()) as { ok: boolean; data: T; error?: { message: string } };
  if (!payload.ok) throw new Error(`${route}: ${payload.error?.message ?? 'unknown'}`);
  return payload.data;
}

test('HTTP API：引擎列表与登录 / 识别 / 自检 / 新建任务都按 packId 走', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'book-studio-multi-api-'));
  const config = new ConfigStore(dir);
  for (const packId of ['pack-a', 'pack-b']) {
    const packDir = path.join(config.paths.userPacksDir, packId);
    fs.mkdirSync(packDir, { recursive: true });
    fs.writeFileSync(
      path.join(packDir, 'pack.json'),
      JSON.stringify({
        id: packId,
        name: `测试引擎 ${packId}`,
        shortName: packId,
        version: '1.0.0',
        protocol: 1,
        runtime: {
          command: [process.execPath, ENGINE_SCRIPT],
          cwd: '.',
          handshake: 'portfile',
          env: { FAKE_PACK_ID: packId },
        },
        capabilities: {
          sources: ['author_articles', 'author_answers', 'author_activity'],
          features: ['browser_login', 'auth_status', 'profile', 'images', 'selftest'],
        },
        urlPatterns: packId === 'pack-b'
          ? ['^https?://xueqiu-test\\.example/']
          : ['^https?://(?:www\\.)?zhihu\\.com/'],
      }),
    );
  }
  config.update({ activePackId: 'pack-a', serverPort: 0 });
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  let server: ServerHandle | null = null;
  try {
    server = await startServer({ config, logs, events, tasks, webDir: config.paths.webDir, port: 0 });
    const base = server.url;

    const info = await call<{ packs: Array<{ id: string; capabilities: { sources: string[] } }> }>(base, 'GET', '/api/info');
    assert.ok(info.packs.some((pack) => pack.id === 'pack-a'));
    assert.ok(info.packs.some((pack) => pack.id === 'pack-b'));

    assert.equal((await call<{ name: string }>(base, 'GET', '/api/engine/auth-status?packId=pack-b')).name, '登录-pack-b');
    assert.equal((await call<{ name: string }>(base, 'POST', '/api/engine/login', { packId: 'pack-b', timeoutMs: 1000 })).name, '登录-pack-b');
    assert.equal((await call<{ checks: Array<{ name: string }> }>(base, 'POST', '/api/engine/selftest', { packId: 'pack-b' })).checks[0].name, 'pack-b');
    assert.equal((await call<{ ok: boolean }>(base, 'POST', '/api/engine/import-cookie', { packId: 'pack-b' })).ok, false);

    const saved = await call<{ id: string; packId: string; contentType: string }>(base, 'POST', '/api/tasks', {
      target: 'u1',
      packId: 'pack-b',
      contentType: 'posts',
      kinds: ['answer', 'article'],
    });
    assert.equal(saved.packId, 'pack-b');
    assert.equal(saved.contentType, 'posts');
    const recognized = await call<{ screenName: string }>(base, 'POST', `/api/tasks/${saved.id}/recognize`, { target: 'u1' });
    assert.equal(recognized.screenName, '作者-pack-b');

    // 新建任务只给链接，不指定 packId：按链接自动认领引擎与默认内容类型
    const auto = await call<{ id: string; packId: string; contentType: string; kinds: string[] }>(base, 'POST', '/api/tasks', {
      target: 'https://xueqiu-test.example/u/1720252828',
    });
    assert.equal(auto.packId, 'pack-b');
    assert.equal(auto.contentType, 'column');
    assert.deepEqual(auto.kinds, ['article']);
    assert.equal(
      (await call<{ screenName: string }>(base, 'POST', `/api/tasks/${auto.id}/recognize`, {})).screenName,
      '作者-pack-b',
    );
  } finally {
    await server?.close();
    await tasks.shutdown();
    logs.close();
    events.close();
  }
});
