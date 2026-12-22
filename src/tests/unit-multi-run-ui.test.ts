/**
 * 多任务同时运行时的界面（档 2 纵向切片 4）。
 *
 * 用与 unit-ui-smoke 相同的 DOM 桩，验证「多个任务同时在跑」在界面上
 * 是两行都在跑、两行各有进度、日志页也能同时看到两个任务。
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';

import { asElement, installDomStub, StubElement, type InstalledStub } from './helpers/dom-stub.js';

let stub: InstalledStub;
let store: InstanceType<typeof import('../web/store.js').Store>;
let views: {
  tasks: typeof import('../web/views/tasks/index.js');
  logs: typeof import('../web/views/logs.js');
};

const ctx = {
  toast: () => undefined,
  navigate: () => undefined,
  refresh: async () => undefined,
};

function makeTask(id: string, name: string) {
  return {
    config: {
      id,
      target: `https://www.zhihu.com/people/${id}`,
      name,
      kinds: ['answer'],
      sort: [{ field: 'voteup', direction: 'desc' }],
      flat: false,
      withComments: false,
      imageMode: 'none',
      useTaxonomy: false,
      incremental: true,
      full: false,
      force: false,
      offline: false,
      volumeLimit: 0,
    },
    runtime: { taskId: id, status: 'running' },
  };
}

function makeProgress(taskId: string, runId: string, done: number) {
  return {
    runId,
    taskId,
    stage: 'detail',
    stageTitle: '取正文',
    status: 'progress',
    done,
    total: 10,
    message: `抓取中 ${done}`,
    updatedAt: Date.now(),
  };
}

before(async () => {
  stub = installDomStub();
  stub.document.registerMountPoint('app');
  stub.document.registerMountPoint('toast-root');
  (globalThis as unknown as { fetch: unknown }).fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ entries: [], lastSeq: 0, stats: { counts: {} }, stages: [] }),
  });
  const { Store } = await import('../web/store.js');
  store = new Store();
  views = {
    tasks: await import('../web/views/tasks/index.js'),
    logs: await import('../web/views/logs.js'),
  };
});

after(() => {
  stub.restore();
});

test('store：两个任务可同时处于运行态，进度互不覆盖', () => {
  const tasks = [makeTask('task-a', '作者 A'), makeTask('task-b', '作者 B')];
  store.setTasks({ tasks, activeRun: null, activeRuns: [
    { taskId: 'task-a', runId: 'run-a1' },
    { taskId: 'task-b', runId: 'run-b1' },
  ] } as never);
  assert.equal(store.isRunning('task-a'), true);
  assert.equal(store.isRunning('task-b'), true);

  store.setProgress('task-a', makeProgress('task-a', 'run-a1', 3) as never);
  store.setProgress('task-b', makeProgress('task-b', 'run-b1', 7) as never);
  assert.equal(store.state.progress.get('task-a')?.done, 3);
  assert.equal(store.state.progress.get('task-b')?.done, 7);

  // A 进入新一轮，只清 A 的旧进度，B 不受影响
  store.setTasks({ tasks, activeRun: null, activeRuns: [
    { taskId: 'task-a', runId: 'run-a2' },
    { taskId: 'task-b', runId: 'run-b1' },
  ] } as never);
  assert.equal(store.state.progress.get('task-a'), undefined, 'A 新一轮应从 0 开始');
  assert.equal(store.state.progress.get('task-b')?.done, 7, 'B 的进度不应被 A 的新一轮清掉');
});

test('任务页：两行同时显示运行中进度，卡片头显示 2 个任务在运行', () => {
  const tasks = [makeTask('task-a', '作者 A'), makeTask('task-b', '作者 B')];
  store.setTasks({ tasks, activeRun: null, activeRuns: [
    { taskId: 'task-a', runId: 'run-a1' },
    { taskId: 'task-b', runId: 'run-b1' },
  ] } as never);
  store.setProgress('task-a', makeProgress('task-a', 'run-a1', 3) as never);
  store.setProgress('task-b', makeProgress('task-b', 'run-b1', 7) as never);

  const view = views.tasks.mountTasksView(ctx as never);
  view.update(store.state as never);
  const root = asElement(view.root);
  const head = root.querySelector('.card-head')?.textContent ?? '';
  assert.match(head, /有 2 个任务在运行/, '卡片头应显示同时运行数量');

  const rows = root.querySelectorAll('.task-row');
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.notEqual(row.querySelector('.progress')?.style.display, 'none', '两行都应显示进度条');
    assert.match(row.querySelector('.chip')?.textContent ?? '', /运行中/);
  }
  assert.equal(root.querySelector('[data-bar="task-a"]')?.style.width, '30%');
  assert.equal(root.querySelector('[data-bar="task-b"]')?.style.width, '70%');
  view.destroy?.();
});

test('日志页：同时呈现两个运行中任务的阶段进度', async () => {
  const tasks = [makeTask('task-a', '作者 A'), makeTask('task-b', '作者 B')];
  store.setTasks({ tasks, activeRun: null, activeRuns: [
    { taskId: 'task-a', runId: 'run-a1' },
    { taskId: 'task-b', runId: 'run-b1' },
  ] } as never);
  store.setProgress('task-a', makeProgress('task-a', 'run-a1', 3) as never, [makeProgress('task-a', 'run-a1', 3) as never]);
  store.setProgress('task-b', makeProgress('task-b', 'run-b1', 7) as never, [makeProgress('task-b', 'run-b1', 7) as never]);

  const view = views.logs.mountLogsView(ctx as never);
  view.update(store.state as never);
  await new Promise((resolve) => setTimeout(resolve, 10));
  const root = asElement(view.root);
  const text = root.textContent ?? '';
  assert.match(text, /作者 A/);
  assert.match(text, /作者 B/);
  assert.equal(root.querySelectorAll('.log-run-block').length, 2, '两个运行各占一块汇总');
  const blocks = root.querySelectorAll('.log-run-block');
  assert.match(blocks[0]?.textContent ?? '', /作者 A/);
  assert.match(blocks[1]?.textContent ?? '', /作者 B/);
  view.destroy?.();
});
