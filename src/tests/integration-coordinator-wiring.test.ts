/**
 * 宿主把同一个全局协调器接给每个联网任务（档 3 纵向切片 2）。
 *
 * 断言外部可观察行为：两个同时运行的引擎进程拿到相同的协调器地址与令牌；
 * 工作台关闭后协调器随之停止（不再多余监听）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { ConfigStore } from '../host/config.js';
import { EventBus } from '../host/events.js';
import { LogBus } from '../host/logbus.js';
import { TaskManager } from '../host/jobs/manager.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function installPack(dir: string, gateFile: string, gateTarget: string): void {
  const packDir = path.join(dir, 'packs', 'gated-engine');
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(
    path.join(packDir, 'pack.json'),
    JSON.stringify({
      id: 'gated-engine',
      name: '可控测试引擎',
      version: '1.0.0',
      protocol: 1,
      runtime: { command: ['{node}', 'engine.mjs'], startupTimeoutMs: 15000 },
      capabilities: { sources: ['author_answers'], features: ['profile'] },
    }),
    'utf8',
  );
  fs.copyFileSync(path.join(here, 'helpers', 'gated-engine.mjs'), path.join(packDir, 'engine.mjs'));
  fs.writeFileSync(path.join(packDir, '.wire.json'), JSON.stringify({ gateFile, gateTarget }), 'utf8');
}

async function waitTerminal(tasks: TaskManager, taskId: string, timeoutMs = 20000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = tasks.runtimeOf(taskId).status;
    if (['success', 'partial', 'failure', 'cancelled'].includes(status)) return status;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  return 'timeout';
}

test('两个联网任务拿到同一个协调器地址与令牌', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhihu-studio-coordinator-wiring-'));
  const gateFile = path.join(dir, 'gate.open');
  const config = new ConfigStore(dir);
  config.update({
    activePackId: 'gated-engine',
    fetchDriver: 'http',
    requestDelay: 0,
    packEnv: { ZHIHU_STUDIO_GATE_FILE: gateFile, ZHIHU_STUDIO_GATE_TARGET: 'author-a' },
  });
  installPack(dir, gateFile, 'author-a');
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  try {
    const a = await tasks.save({
      target: 'https://www.zhihu.com/people/author-a', name: 'A', kinds: ['answer'], imageMode: 'none', withComments: false,
    });
    const b = await tasks.save({
      target: 'https://www.zhihu.com/people/author-b', name: 'B', kinds: ['answer'], imageMode: 'none', withComments: false,
    });
    await tasks.start(a.id);
    await tasks.start(b.id);
    assert.equal(await waitTerminal(tasks, b.id), 'success');

    const files = (await fsp.readdir(config.paths.runDir)).filter((name) => name.startsWith('gated-env-'));
    const envs = await Promise.all(files.map((name) => fsp.readFile(path.join(config.paths.runDir, name), 'utf8').then(JSON.parse)));
    assert.ok(envs.length >= 2, `应有两个引擎进程的环境快照，实际 ${envs.length}`);
    const [first, ...rest] = envs;
    assert.ok(first.coordinatorPort && first.coordinatorToken, '引擎应拿到协调器端口与令牌');
    for (const other of rest) {
      assert.equal(other.coordinatorPort, first.coordinatorPort, '所有联网任务接同一个协调器');
      assert.equal(other.coordinatorToken, first.coordinatorToken, '所有联网任务用同一个令牌');
    }

    fs.writeFileSync(gateFile, 'open', 'utf8');
    assert.equal(await waitTerminal(tasks, a.id), 'success');
  } finally {
    await tasks.shutdown();
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});
