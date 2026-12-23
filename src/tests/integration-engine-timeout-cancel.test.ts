/**
 * 引擎命令超时与取消可中断（第 2 步纵向切片 A）。
 *
 * 旧实现：list/detail/comments 没传 signal，也没有空闲超时；
 * 引擎某条命令卡住时任务永远停在「运行中」，点取消也断不开连接。
 * 这里用可控引擎模拟「收到命令后一声不吭」，验证超时报错与取消立刻退出。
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

function installPack(dir: string, env: Record<string, string>): void {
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
  fs.writeFileSync(path.join(packDir, '.env.json'), JSON.stringify(env), 'utf8');
}

async function waitTerminal(tasks: TaskManager, taskId: string, timeoutMs = 15000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = tasks.runtimeOf(taskId).status;
    if (['success', 'partial', 'failure', 'cancelled'].includes(status)) return status;
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  return 'timeout';
}

function setup(dir: string, env: Record<string, string>) {
  const config = new ConfigStore(dir);
  config.update({ activePackId: 'gated-engine', fetchDriver: 'http', requestDelay: 0, packEnv: env });
  installPack(dir, env);
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  return { config, logs, events, tasks };
}

async function addTask(tasks: TaskManager, id: string) {
  return tasks.save({
    target: `https://www.zhihu.com/people/${id}`,
    name: `作者 ${id}`,
    kinds: ['answer'],
    imageMode: 'none',
    withComments: false,
  });
}

test('引擎命令长时间无响应时，任务明确失败而不是永远转', { timeout: 30000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhihu-studio-timeout-'));
  const prev = process.env.ZHIHU_STUDIO_ENGINE_IDLE_TIMEOUT_MS;
  process.env.ZHIHU_STUDIO_ENGINE_IDLE_TIMEOUT_MS = '1200';
  const { logs, events, tasks } = setup(dir, { ZHIHU_STUDIO_SILENT_CMD: 'item.detail' });
  try {
    const task = await addTask(tasks, 'author-silent');
    await tasks.start(task.id);
    assert.equal(await waitTerminal(tasks, task.id), 'failure');
    assert.match(tasks.runtimeOf(task.id).message ?? '', /无响应|超时/);
  } finally {
    if (prev === undefined) delete process.env.ZHIHU_STUDIO_ENGINE_IDLE_TIMEOUT_MS;
    else process.env.ZHIHU_STUDIO_ENGINE_IDLE_TIMEOUT_MS = prev;
    await tasks.shutdown();
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('取消正在静默等待的任务能立即退出', { timeout: 30000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhihu-studio-cancel-silent-'));
  const { logs, events, tasks } = setup(dir, { ZHIHU_STUDIO_SILENT_CMD: 'item.detail' });
  try {
    const task = await addTask(tasks, 'author-cancel');
    await tasks.start(task.id);
    // 等到它进入取正文阶段（静默等 item.detail）
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (tasks.runtimeOf(task.id).progress?.stage === 'detail') break;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    assert.equal(tasks.runtimeOf(task.id).progress?.stage, 'detail', '应已进入取正文阶段');
    const started = Date.now();
    assert.equal(tasks.cancel(task.id), true);
    assert.equal(await waitTerminal(tasks, task.id), 'cancelled');
    assert.ok(Date.now() - started < 5000, '取消应立刻生效，不应等引擎自己回话');
  } finally {
    await tasks.shutdown();
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});
