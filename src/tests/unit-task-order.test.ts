/**
 * 任务顺序与创建时间（回归：「新任务排在最后，每次都要拉滚动条」）。
 *
 * 覆盖三件事：
 * 1. 老版本 tasks.json（没有 createdAt）读进来后保持原相对顺序，不会被补成"刚建的"；
 * 2. 新建任务写入 createdAt 并排在列表最前，编辑老任务不会改 createdAt；
 * 3. 顺序落盘后重启依然成立（不是只活在内存里）；
 * 4. 重新运行老任务会把它带到最前，之后新建的任务又在它前面。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ConfigStore } from '../host/config.js';
import { EventBus } from '../host/events.js';
import { LogBus } from '../host/logbus.js';
import { TaskManager } from '../host/jobs/manager.js';

/** 老版本清单里的一条任务（没有 createdAt 字段）。 */
function legacyTask(id: string, name: string): Record<string, unknown> {
  return {
    id,
    target: `https://www.zhihu.com/people/${id}`,
    name,
    kinds: ['answer'],
    sort: [{ field: 'voteup', direction: 'desc' }],
    flat: false,
    withComments: false,
    commentScan: 100,
    commentTop: 50,
    commentReplies: 10,
    imageMode: 'original',
    useTaxonomy: false,
    incremental: true,
    full: false,
    force: false,
    offline: false,
    volumeLimit: 0,
  };
}

test('任务清单：新建任务排最前，老任务不会被当成刚建的', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhihu-studio-order-'));
  fs.writeFileSync(path.join(dir, 'tasks.json'), JSON.stringify([legacyTask('old-a', '旧任务 A'), legacyTask('old-b', '旧任务 B')]), 'utf8');

  const config = new ConfigStore(dir);
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const manager = new TaskManager(config, logs, events);
  try {
    // 老清单：原顺序，且没有凭空多出 createdAt
    assert.deepEqual(manager.list().map((view) => view.config.id), ['old-a', 'old-b']);
    assert.equal(manager.get('old-a')?.createdAt, undefined, '老任务不该被补上创建时间');

    const created = await manager.save({ target: 'https://www.zhihu.com/people/new', name: '新任务' });
    assert.ok(created.createdAt && created.createdAt > 0, '新建任务应写入 createdAt');
    assert.deepEqual(manager.list().map((view) => view.config.id), [created.id, 'old-a', 'old-b'], '新任务应排最前');

    // 编辑老任务：不产生时间戳，也不会因此跳到最前
    const edited = await manager.save({ id: 'old-a', name: '旧任务 A（改）' });
    assert.equal(edited.createdAt, undefined, '编辑老任务不该补 createdAt');
    assert.deepEqual(manager.list().map((view) => view.config.id), [created.id, 'old-a', 'old-b']);

    // 编辑新任务：createdAt 不变，位置不变
    const renamed = await manager.save({ id: created.id, name: '新任务（改）' });
    assert.equal(renamed.createdAt, created.createdAt, '编辑任务不该改 createdAt');

    // 重启（重新读 tasks.json）：顺序依旧
    const reopened = new TaskManager(config, logs, events);
    assert.deepEqual(reopened.list().map((view) => view.config.id), [created.id, 'old-a', 'old-b']);
    const persisted = JSON.parse(fs.readFileSync(config.paths.tasksFile, 'utf8')) as Array<{ id: string; createdAt?: number }>;
    assert.equal(persisted.find((task) => task.id === created.id)?.createdAt, created.createdAt, 'createdAt 应落盘');
  } finally {
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

test('任务清单：重新运行的任务排最前，重启后依然成立', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zhihu-studio-rerun-'));
  fs.writeFileSync(
    path.join(dir, 'tasks.json'),
    JSON.stringify([legacyTask('old-a', '旧任务 A'), legacyTask('old-b', '旧任务 B')]),
    'utf8',
  );

  const config = new ConfigStore(dir);
  const logs = new LogBus(config.paths.logsDir);
  const events = new EventBus();
  const manager = new TaskManager(config, logs, events);
  try {
    const created = await manager.save({ target: 'https://www.zhihu.com/people/new', name: '新任务' });
    assert.deepEqual(manager.list().map((view) => view.config.id), [created.id, 'old-a', 'old-b']);

    // 只测顺序，不真的拉起引擎：把流水线换成一个立刻结束的空实现
    (manager as unknown as { execute: () => Promise<void> }).execute = async () => undefined;
    await manager.start('old-a');

    assert.ok(manager.get('old-a')?.lastRunAt && manager.get('old-a')!.lastRunAt! > 0, '重新运行应记下时间');
    assert.equal(manager.get('old-a')?.createdAt, undefined, '重新运行不该把老任务伪装成新建的');
    assert.deepEqual(
      manager.list().map((view) => view.config.id),
      ['old-a', created.id, 'old-b'],
      '重新运行的任务应排最前',
    );

    // 再建一个：新任务又在最前
    const newer = await manager.save({ target: 'https://www.zhihu.com/people/newer', name: '更新的任务' });
    assert.deepEqual(manager.list().map((view) => view.config.id), [newer.id, 'old-a', created.id, 'old-b']);

    // 重启：顺序与时间戳都落了盘
    const reopened = new TaskManager(config, logs, events);
    assert.deepEqual(reopened.list().map((view) => view.config.id), [newer.id, 'old-a', created.id, 'old-b']);
    const persisted = JSON.parse(fs.readFileSync(config.paths.tasksFile, 'utf8')) as Array<{ id: string; lastRunAt?: number }>;
    assert.equal(persisted.find((task) => task.id === 'old-a')?.lastRunAt, manager.get('old-a')?.lastRunAt, 'lastRunAt 应落盘');
  } finally {
    logs.close();
    events.close();
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});
