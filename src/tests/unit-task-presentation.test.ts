import assert from 'node:assert/strict';
import test from 'node:test';

import type { RunProgress, TaskConfig, TaskRuntime } from '../shared/contracts.js';
import {
  describeActiveRuns,
  filterTaskEntries,
  formatWhen,
  primaryAction,
  summarizeTaskStates,
  taskDisplayName,
  taskStateKey,
} from '../web/task-presentation.js';

function config(overrides: Partial<TaskConfig> = {}): TaskConfig {
  return {
    id: 'task-a',
    target: 'https://www.zhihu.com/people/demo-author',
    name: '演示文集',
    kinds: ['answer', 'article'],
    source: 'authored',
    sort: [{ field: 'commentCount', direction: 'desc' }],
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
    ...overrides,
  };
}

function runtime(status: TaskRuntime['status'], extra: Partial<TaskRuntime> = {}): TaskRuntime {
  return { taskId: 'task-a', status, ...extra };
}

function progress(overrides: Partial<RunProgress> = {}): RunProgress {
  return {
    runId: 'run-1',
    taskId: 'task-a',
    stage: 'detail',
    stageTitle: '取正文',
    status: 'progress',
    done: 45,
    total: 100,
    message: '正在抓取第 45 篇',
    updatedAt: Date.now(),
    ...overrides,
  };
}

test('主按钮：没跑过叫「开始」，跑过的默认说「增量更新」，全量/强制配置不骗人', () => {
  assert.equal(primaryAction(config()).label, '开始', '新建从未跑过的任务应是开始');
  assert.equal(primaryAction(config(), runtime('idle')).label, '开始');

  assert.equal(primaryAction(config({ lastRunAt: 1000 })).label, '增量更新', 'lastRunAt 说明跑过');
  const completed = primaryAction(config(), runtime('success'));
  assert.equal(completed.label, '增量更新');
  assert.match(completed.hint, /只补新发布|已有缓存/);
  assert.match(completed.hint, /失败/, '增量更新应说明会补抓上次失败的正文');
  assert.equal(primaryAction(config(), runtime('interrupted')).label, '增量更新', '中断过的任务缓存还在，可增量继续');

  assert.equal(primaryAction(config({ incremental: false }), runtime('success')).label, '全量重抓');
  assert.equal(primaryAction(config({ full: true }), runtime('success')).label, '全量重抓');
  assert.equal(primaryAction(config({ force: true }), runtime('success')).label, '重新抓取');
  assert.equal(primaryAction(config({ offline: true }), runtime('success')).label, '重新排版');
});

test('任务名称：书名优先，其次由昵称生成默认书名，再退回目标 token', () => {
  assert.equal(taskDisplayName(config()), '演示文集');
  assert.equal(
    taskDisplayName(config({ name: '', authorName: '张三', kinds: ['answer'], source: 'authored' })),
    '张三的回答合集',
  );
  assert.equal(
    taskDisplayName(config({ name: '  ', authorName: '', target: 'https://www.zhihu.com/people/demo-author/answers' })),
    '作者 demo-author',
  );
  // 新引擎（如雪球）的链接也按同一规则取标识，不带站点名
  assert.equal(
    taskDisplayName(config({ name: '  ', authorName: '', target: 'https://xueqiu.com/u/123456' })),
    '作者 123456',
  );
});

test('结束时间：今天/昨天说人话，更早标日期', () => {
  const now = new Date(2026, 11, 23, 10, 40).getTime();
  assert.equal(formatWhen(new Date(2026, 11, 23, 9, 5).getTime(), now), '今天 09:05');
  assert.equal(formatWhen(new Date(2026, 11, 22, 22, 10).getTime(), now), '昨天 22:10');
  assert.equal(formatWhen(new Date(2026, 11, 20, 8, 0).getTime(), now), '12月20日 08:00');
  assert.equal(formatWhen(new Date(2025, 11, 20, 8, 0).getTime(), now), '2025年12月20日 08:00');
  assert.equal(formatWhen(undefined, now), '');
});

test('顶栏运行提示：显示书名 + 运行方式 + 阶段百分比，而不是裸链接；空闲返回 null', () => {
  const task = {
    config: config({ name: '熊一熊大肉包的知乎文集' }),
    runtime: runtime('running', { mode: 'incremental' }),
  };
  const info = describeActiveRuns({
    tasks: [task],
    activeRuns: [{ taskId: 'task-a', runId: 'run-1' }],
    progress: new Map([['task-a', progress({ done: 45, total: 100 })]]),
  });
  assert.ok(info);
  assert.equal(info!.text, '正在增量更新《熊一熊大肉包的知乎文集》 · 取正文 45%');
  assert.match(info!.detail, /正在抓取第 45 篇/);
  assert.match(info!.detail, /点击查看任务/);
  assert.equal(info!.count, 1);

  assert.equal(
    describeActiveRuns({ tasks: [task], activeRuns: [], progress: new Map() }),
    null,
    '没有运行中任务时应隐藏整条提示',
  );
});

test('顶栏运行提示：万级篇目显示一位小数和篇数，进度不再像卡住', () => {
  const task = {
    config: config({ name: '观察者毛豆的知乎赞同合集' }),
    runtime: runtime('running', { mode: 'incremental' }),
  };
  const info = describeActiveRuns({
    tasks: [task],
    activeRuns: [{ taskId: 'task-a', runId: 'run-1' }],
    progress: new Map([['task-a', progress({ done: 8915, total: 22721, message: '8915/22721 篇' })]]),
  });
  assert.ok(info);
  assert.match(info!.text, /取正文 39\.2% 8915\/22721/);
});

test('顶栏运行提示：多个任务同时跑时列出书名与各自进度', () => {
  const tasks = [
    { config: config({ id: 'a', name: '书 A' }), runtime: runtime('running', { taskId: 'a', mode: 'initial' }) },
    { config: config({ id: 'b', name: '书 B' }), runtime: runtime('running', { taskId: 'b', mode: 'incremental' }) },
  ];
  const info = describeActiveRuns({
    tasks,
    activeRuns: [
      { taskId: 'a', runId: 'r1' },
      { taskId: 'b', runId: 'r2' },
    ],
    progress: new Map([
      ['a', progress({ taskId: 'a', stageTitle: '列清单', done: 1, total: 4, message: '列出回答' })],
      ['b', progress({ taskId: 'b', stageTitle: '写 Markdown', done: 2, total: 4, message: '渲染第 2 章' })],
    ]),
  });
  assert.ok(info);
  assert.equal(info!.text, '正在运行 2 个任务：书 A、书 B');
  assert.equal(info!.count, 2);
  assert.match(info!.detail, /书 A：正在生成 · 列清单 25%/);
  assert.match(info!.detail, /书 B：正在增量更新 · 写 Markdown 50%/);
});

test('卡片头总览：按状态分类计数，重启后仍能一眼看出已完成与未开始', () => {
  const tasks = [
    { config: config({ id: 'run' }), runtime: runtime('idle') },
    { config: config({ id: 'ok' }), runtime: runtime('success') },
    { config: config({ id: 'part' }), runtime: runtime('partial') },
    { config: config({ id: 'fail' }), runtime: runtime('failure') },
    { config: config({ id: 'cancel' }), runtime: runtime('cancelled') },
    { config: config({ id: 'int' }), runtime: runtime('interrupted') },
    { config: config({ id: 'fresh' }), runtime: runtime('idle') },
  ];
  const chips = summarizeTaskStates(tasks, [{ taskId: 'run', runId: 'r1' }]);
  assert.deepEqual(
    chips.map((chip) => [chip.key, chip.label, chip.count, chip.tone]),
    [
      ['running', '运行中', 1, 'accent'],
      ['success', '已完成', 1, 'ok'],
      ['partial', '部分完成', 1, 'warn'],
      ['failure', '失败', 1, 'error'],
      ['unfinished', '未完成', 2, 'warn'],
      ['idle', '未开始', 1, ''],
    ],
  );
  assert.equal(chips[0]?.pulse, true);

  const idle = summarizeTaskStates([{ config: config({ id: 'x' }), runtime: runtime('idle') }], []);
  assert.deepEqual(idle.map((chip) => [chip.key, chip.label, chip.count]), [['idle', '未开始', 1]]);
});

test('卡片头标签筛选：按状态分类，运行中始终保留并排在最前', () => {
  const tasks = [
    { config: config({ id: 'done-old' }), runtime: runtime('success', { taskId: 'done-old' }) },
    { config: config({ id: 'failed' }), runtime: runtime('failure', { taskId: 'failed' }) },
    { config: config({ id: 'int' }), runtime: runtime('interrupted', { taskId: 'int' }) },
    { config: config({ id: 'running' }), runtime: runtime('idle', { taskId: 'running' }) },
    { config: config({ id: 'done-new' }), runtime: runtime('success', { taskId: 'done-new' }) },
  ];
  const activeRuns = [{ taskId: 'running', runId: 'r1' }];
  const activeIds = new Set(['running']);
  assert.equal(taskStateKey(tasks[3]!, activeIds), 'running', 'activeRuns 里的任务归为运行中');
  assert.equal(taskStateKey(tasks[1]!, activeIds), 'failure');
  assert.equal(taskStateKey(tasks[2]!, activeIds), 'unfinished');

  const ids = (filter: Parameters<typeof filterTaskEntries>[0]['filter']): string[] =>
    filterTaskEntries({ tasks, activeRuns, filter }).map((entry) => entry.config.id);

  // 全部：保留原顺序，但运行中置顶，不让筛选/刷新把正在出书的任务压到后面
  assert.deepEqual(ids('all'), ['running', 'done-old', 'failed', 'int', 'done-new']);
  // 点「失败」：只看失败的那一条 + 正在跑的那一条（运行中不被藏起来）
  assert.deepEqual(ids('failure'), ['running', 'failed']);
  assert.deepEqual(ids('unfinished'), ['running', 'int']);
  assert.deepEqual(ids('success'), ['running', 'done-old', 'done-new']);
  assert.deepEqual(ids('running'), ['running']);
  // 即使某一类当前为 0 条，正在跑的任务也不会从列表里消失
  assert.deepEqual(ids('idle'), ['running']);
});
