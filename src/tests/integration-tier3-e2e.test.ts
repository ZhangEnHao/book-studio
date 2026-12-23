/**
 * 档 3 端到端验收：两个真实联网任务同时跑，都接同一全局节奏协调器并正常出书。
 * 用假知乎服务器替代真实网络；本机无真实凭据，真实风控边界不在本测试范围内。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { startFakeZhihu } from './helpers/fake-zhihu.js';
import { ConfigStore } from '../host/config.js';
import { EventBus } from '../host/events.js';
import { LogBus } from '../host/logbus.js';
import { TaskManager } from '../host/jobs/manager.js';

async function waitTerminal(tasks: TaskManager, taskId: string, timeoutMs = 120000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = tasks.runtimeOf(taskId).status;
    if (['success', 'partial', 'failure', 'cancelled'].includes(status)) return status;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return 'timeout';
}

test('两个联网任务同时跑，共用协调器且都正常出书', { timeout: 180000 }, async () => {
  const server = await startFakeZhihu({ total: 20, jsonCap: 20, htmlPageSize: 20, bodyRepeat: 1 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhihu-studio-tier3-e2e-'));
  const config = new ConfigStore(dir);
  const cookie = 'z_c0=fake; d_c0=fake-dc0';
  config.update({
    activePackId: 'zhihu-spyder',
    cookie,
    fetchDriver: 'http',
    requestDelay: 0,
    detailConcurrency: 1,
    packEnv: {
      ZHIHU_STUDIO_BASE_URL: server.baseUrl,
      ZHIHU_STUDIO_COOKIE: cookie,
      ZHIHU_STUDIO_DRIVER: 'http',
    },
  });
  const logs = new LogBus(config.paths.logsDir, 6000);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  try {
    const a = await tasks.save({
      target: 'https://www.zhihu.com/people/fake-author', name: '任务 A', kinds: ['answer'],
      imageMode: 'none', withComments: false,
    });
    const b = await tasks.save({
      target: 'https://www.zhihu.com/people/fake-author-2', name: '任务 B', kinds: ['answer'],
      imageMode: 'none', withComments: false,
    });
    await tasks.start(a.id);
    await tasks.start(b.id);
    const sa = await waitTerminal(tasks, a.id);
    const sb = await waitTerminal(tasks, b.id);
    assert.equal(sa, 'success', `任务 A 应成功，实际 ${sa}`);
    assert.equal(sb, 'success', `任务 B 应成功，实际 ${sb}：${tasks.runtimeOf(b.id).message ?? ''}`);

    const envs = (await fsp.readdir(path.join(config.paths.dataDir, 'runtime')))
      .filter((name) => name.startsWith('pack-zhihu-spyder-run-') && name.endsWith('.port'));
    assert.ok(envs.length >= 2, '两个联网运行应各有独立引擎实例');
  } finally {
    await tasks.shutdown();
    logs.close();
    events.close();
    await server.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});
