/**
 * 档 2：多任务同时运行（纵向切片 1）。
 *
 * 用可控测试引擎（NDJSON 协议边界替身）让任务 A 卡在列清单，
 * 同时启动任务 B：B 必须能进入运行态并跑完，A 不受影响；
 * 放开闸门后 A 也跑完，两者各自有产物与统计。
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

function installGatedPack(dataDir: string, gateFile: string, gateTarget: string): void {
  const packDir = path.join(dataDir, 'packs', 'gated-engine');
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(
    path.join(packDir, 'pack.json'),
    JSON.stringify({
      id: 'gated-engine',
      name: '可控并行测试引擎',
      version: '1.0.0',
      protocol: 1,
      runtime: { command: ['{node}', 'engine.mjs'], startupTimeoutMs: 15000 },
      capabilities: { sources: ['author_answers'], features: ['profile'] },
    }),
    'utf8',
  );
  fs.copyFileSync(path.join(here, 'helpers', 'gated-engine.mjs'), path.join(packDir, 'engine.mjs'));
  fs.writeFileSync(path.join(packDir, '.gate.json'), JSON.stringify({ gateFile, gateTarget }), 'utf8');
}

async function waitTerminal(tasks: TaskManager, taskId: string, timeoutMs = 30000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = tasks.runtimeOf(taskId).status;
    if (['success', 'partial', 'failure', 'cancelled'].includes(status)) return status;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return 'timeout';
}

test('两个任务可以同时运行，各自完成并带上本轮统计', { timeout: 90000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhihu-studio-parallel-'));
  const gateFile = path.join(dir, 'gate.open');
  const config = new ConfigStore(dir);
  config.update({
    activePackId: 'gated-engine',
    fetchDriver: 'http',
    requestDelay: 0,
    packEnv: {
      ZHIHU_STUDIO_GATE_FILE: gateFile,
      ZHIHU_STUDIO_GATE_TARGET: 'author-a',
    },
  });
  installGatedPack(dir, gateFile, 'author-a');

  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  try {
    const a = await tasks.save({
      target: 'https://www.zhihu.com/people/author-a',
      name: '作者 A',
      kinds: ['answer'],
      imageMode: 'none',
      withComments: false,
    });
    const b = await tasks.save({
      target: 'https://www.zhihu.com/people/author-b',
      name: '作者 B',
      kinds: ['answer'],
      imageMode: 'none',
      withComments: false,
    });

    await tasks.start(a.id);
    // A 已经卡住，B 仍应能开始，而不是被「已有任务在运行」拦住
    await tasks.start(b.id);
    assert.equal(tasks.runtimeOf(a.id).status, 'running');
    assert.equal(tasks.runtimeOf(b.id).status, 'running');
    const snapshot = tasks.snapshot() as unknown as { activeRuns?: Array<{ taskId: string; runId: string }> };
    assert.deepEqual(
      (snapshot.activeRuns ?? []).map((run) => run.taskId).sort(),
      [a.id, b.id].sort(),
      '快照应同时包含两个运行中任务',
    );

    assert.equal(await waitTerminal(tasks, b.id), 'success', 'B 不应等 A 放开闸门');
    assert.equal(tasks.runtimeOf(a.id).status, 'running', 'A 仍在等闸门，不应被 B 的结束影响');

    fs.writeFileSync(gateFile, 'open', 'utf8');
    assert.equal(await waitTerminal(tasks, a.id), 'success');

    for (const task of [a, b]) {
      const result = tasks.runtimeOf(task.id).result as { metrics?: { calls: number } } | undefined;
      assert.ok((result?.metrics?.calls ?? 0) > 0, `${task.name} 应有本轮统计`);
    }
  } finally {
    await tasks.shutdown();
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

function makeTaskManager(dir: string, gateFile: string, gateTarget: string, extra: Record<string, unknown> = {}) {
  const config = new ConfigStore(dir);
  config.update({
    activePackId: 'gated-engine',
    fetchDriver: 'http',
    requestDelay: 0,
    packEnv: {
      ZHIHU_STUDIO_GATE_FILE: gateFile,
      ZHIHU_STUDIO_GATE_TARGET: gateTarget,
    },
    ...extra,
  });
  installGatedPack(dir, gateFile, gateTarget);
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const tasks = new TaskManager(config, logs, events);
  return { config, logs, events, tasks };
}

async function addTask(tasks: TaskManager, id: string, extra: Record<string, unknown> = {}) {
  return tasks.save({
    target: `https://www.zhihu.com/people/${id}`,
    name: `作者 ${id}`,
    kinds: ['answer'],
    imageMode: 'none',
    withComments: false,
    ...extra,
  });
}

test('同时上限为 2，离线重排不占名额，取消一个不影响另一个', { timeout: 90000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhihu-studio-parallel-cap-'));
  const gateFile = path.join(dir, 'gate.open');
  const { logs, events, tasks } = makeTaskManager(dir, gateFile, 'author-a,author-b');
  try {
    const a = await addTask(tasks, 'author-a');
    const b = await addTask(tasks, 'author-b');
    const c = await addTask(tasks, 'author-c');

    await tasks.start(a.id);
    await tasks.start(b.id);
    await assert.rejects(() => tasks.start(c.id), /同时最多运行 2 个联网任务/);
    // 离线重排版完全不联网，不应被联网名额挡住
    assert.ok((await tasks.start(c.id, { offline: true })).runId);

    assert.equal(tasks.cancel(a.id), true);
    assert.equal(await waitTerminal(tasks, a.id), 'cancelled');
    assert.equal(tasks.runtimeOf(b.id).status, 'running', '取消 A 不应影响 B');

    fs.writeFileSync(gateFile, 'open', 'utf8');
    assert.equal(await waitTerminal(tasks, b.id), 'success');
    assert.equal(await waitTerminal(tasks, c.id), 'failure', '离线重排没有本地工作区，应明确失败而不是被上限拦住');
    assert.match(tasks.runtimeOf(c.id).message ?? '', /没找到/);
  } finally {
    await tasks.shutdown();
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('浏览器模式一次只运行一个联网任务', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhihu-studio-parallel-browser-'));
  const gateFile = path.join(dir, 'gate.open');
  const { logs, events, tasks } = makeTaskManager(dir, gateFile, 'author-a', { fetchDriver: 'browser' });
  try {
    const a = await addTask(tasks, 'author-a');
    const b = await addTask(tasks, 'author-b');
    await tasks.start(a.id);
    await assert.rejects(() => tasks.start(b.id), /浏览器模式一次只运行一个任务/);
    fs.writeFileSync(gateFile, 'open', 'utf8');
    assert.equal(await waitTerminal(tasks, a.id), 'success');
    await tasks.start(b.id);
    assert.equal(await waitTerminal(tasks, b.id), 'success');
  } finally {
    await tasks.shutdown();
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('同一本书（同一作者同一来源）不能同时跑两个任务', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhihu-studio-parallel-samebook-'));
  const gateFile = path.join(dir, 'gate.open');
  const { logs, events, tasks } = makeTaskManager(dir, gateFile, 'author-a');
  try {
    const a = await addTask(tasks, 'author-a');
    const same = await tasks.save({
      target: 'https://www.zhihu.com/people/author-a/',
      name: '同一个作者 A',
      kinds: ['answer'],
      imageMode: 'none',
      withComments: false,
    });
    const sameOffline = await tasks.save({
      target: 'https://www.zhihu.com/people/author-a',
      name: '离线重排同一个作者 A',
      kinds: ['answer'],
      imageMode: 'none',
      withComments: false,
    });
    const other = await addTask(tasks, 'author-b');

    await tasks.start(a.id);
    await assert.rejects(() => tasks.start(same.id), /这本书已经在生成中/);
    await assert.rejects(() => tasks.start(sameOffline.id, { offline: true }), /这本书已经在生成中/);
    // 不同作者仍可同时跑
    await tasks.start(other.id);
    assert.equal(tasks.runtimeOf(other.id).status, 'running');
    fs.writeFileSync(gateFile, 'open', 'utf8');
    assert.equal(await waitTerminal(tasks, a.id), 'success');
    assert.equal(await waitTerminal(tasks, other.id), 'success');
  } finally {
    await tasks.shutdown();
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('导入登录凭据不掐断正在运行的任务', { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhihu-studio-parallel-auth-'));
  const gateFile = path.join(dir, 'gate.open');
  const { logs, events, tasks } = makeTaskManager(dir, gateFile, 'author-a');
  try {
    const a = await addTask(tasks, 'author-a');
    await tasks.start(a.id);
    const imported = await tasks.importCookieFromBrowser();
    assert.equal(imported.ok, true, '应能从引擎导出凭据');
    assert.equal(tasks.runtimeOf(a.id).status, 'running', '导入凭据不应掐断已启动的任务');
    fs.writeFileSync(gateFile, 'open', 'utf8');
    assert.equal(await waitTerminal(tasks, a.id), 'success');
  } finally {
    await tasks.shutdown();
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});
