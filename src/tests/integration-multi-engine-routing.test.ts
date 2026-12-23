/**
 * 双引擎全局功能路由：任务新建/运行、登录、识别、自检、凭据导入都按引擎走。
 */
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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENGINE_SCRIPT = path.join(HERE, 'helpers', 'multi-engine.mjs');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'book-studio-multi-'));
  const config = new ConfigStore(dir);
  const packsDir = config.paths.userPacksDir;
  for (const packId of ['pack-a', 'pack-b']) {
    const packDir = path.join(packsDir, packId);
    fs.mkdirSync(packDir, { recursive: true });
    const capabilities = packId === 'pack-a'
      ? {
          sources: ['author_answers', 'author_articles', 'author_liked'],
          features: ['browser_login', 'auth_status', 'cookie_import', 'http_driver', 'profile', 'images', 'selftest'],
        }
      : {
          sources: ['author_articles', 'author_answers', 'author_activity'],
          features: ['browser_login', 'auth_status', 'profile', 'images', 'selftest', 'cover'],
        };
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
        capabilities,
      }),
    );
  }
  config.update({ activePackId: 'pack-a', cookie: 'z_c0=existing' });
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  return { dir, config, logs, events, tasks };
}

async function waitForFinish(tasks: TaskManager, taskId: string): Promise<void> {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const status = tasks.runtimeOf(taskId).status;
    if (status === 'success' || status === 'partial' || status === 'failure') return;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`任务 ${taskId} 超时未结束`);
}

test('登录 / 识别 / 自检 / 凭据导入按指定引擎走，不串到另一个引擎', { timeout: 60000 }, async () => {
  const env = setup();
  const { tasks, config } = env;
  try {
    assert.equal(await tasks.authStatus('pack-a').then((r) => r.name), '登录-pack-a');
    assert.equal(await tasks.authStatus('pack-b').then((r) => r.name), '登录-pack-b');
    assert.equal(await tasks.login({ timeoutMs: 1000, packId: 'pack-b' }).then((r) => r.name), '登录-pack-b');
    assert.equal((await tasks.recognize('u1', 'pack-b')).screenName, '作者-pack-b');
    assert.equal((await tasks.selftest('pack-b') as { checks: Array<{ name: string }> }).checks[0].name, 'pack-b');
    // pack-b 没声明 cookie_import：导入应被跳过，不能覆盖已有 Cookie
    const imported = await tasks.importCookieFromBrowser('pack-b');
    assert.equal(imported.ok, false);
    assert.equal(config.get().cookie, 'z_c0=existing');
  } finally {
    await tasks.shutdown();
    env.logs.close();
    env.events.close();
  }
});

test('两个引擎的同名作者任务各写各的工作区，默认引擎跟着设置页', { timeout: 60000 }, async () => {
  const env = setup();
  const { tasks, config } = env;
  try {
    const first = await tasks.save({ target: 'u1', packId: 'pack-a', contentType: 'mix' });
    const second = await tasks.save({ target: 'u1', packId: 'pack-b', contentType: 'posts', kinds: ['answer', 'article'] });
    assert.equal(first.packId, 'pack-a');
    assert.equal(second.packId, 'pack-b');
    const implicit = await tasks.save({ target: 'u2' });
    assert.equal(implicit.packId, 'pack-a', '新建任务默认跟随设置页选中的引擎');

    await tasks.start(first.id);
    await tasks.start(second.id);
    await Promise.all([waitForFinish(tasks, first.id), waitForFinish(tasks, second.id)]);
    assert.equal(tasks.runtimeOf(first.id).status, 'success');
    assert.equal(tasks.runtimeOf(second.id).status, 'success');

    const storeA = await tasks.workspaceFor(first.id);
    const storeB = await tasks.workspaceFor(second.id);
    assert.ok(storeA && storeB);
    assert.notEqual(storeA.root, storeB.root, '不同引擎的同名作者不能写到同一本书');
    const itemA = await storeA.loadItem('answer', 'pack-a-answer-1');
    const itemB = await storeB.loadItem('article', 'pack-b-activity-1');
    assert.match(itemA?.bodyMd ?? '', /pack-a/);
    assert.match(itemB?.bodyMd ?? '', /pack-b/);
  } finally {
    await tasks.shutdown();
    env.logs.close();
    env.events.close();
  }
});
