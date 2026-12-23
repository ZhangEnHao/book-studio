/**
 * 正文/评论阶段里引擎的篇内进度（如「图片 1/5」）不能冲掉阶段自己的篇数进度。
 *
 * 病灶：引擎 progress 事件里的 done/total 是「当前这篇的第几张图」，
 * 直接透传给宿主会覆盖「第几篇 / 共几篇」，进度条一会儿 12/345、一会儿 1/5 往回跳。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { bindEngineEvents } from '../host/pipeline/stages.js';
import type { BuildState, StageHooks } from '../host/pipeline/registry.js';

function makeHooks(reports: Array<{ done?: number; total?: number; message?: string }>): StageHooks {
  return {
    report: (_status, options = {}) => {
      reports.push({ done: options.done, total: options.total, message: options.message });
    },
    signal: new AbortController().signal,
    isCancelled: () => false,
    throwIfCancelled: () => undefined,
  };
}

const state = {
  logger: { write: () => undefined, info: () => undefined, warn: () => undefined, debug: () => undefined, error: () => undefined },
} as unknown as BuildState;

test('正文/评论阶段：引擎篇内进度只更新文案，不覆盖阶段的 done/total', () => {
  const reports: Array<{ done?: number; total?: number; message?: string }> = [];
  const onEvent = bindEngineEvents(state, makeHooks(reports), 'detail.answer', true);
  onEvent({ id: 'r1', t: 'progress', stage: 'detail.images', done: 1, total: 5, msg: '图片 1/5' });
  assert.equal(reports.length, 1);
  assert.equal(reports[0]?.message, '图片 1/5');
  assert.equal(reports[0]?.done, undefined, '不该把图片序号当成篇数进度');
  assert.equal(reports[0]?.total, undefined, '不该把图片总数当成篇数总数');
});

test('列表阶段：引擎分页进度照旧带 done/total', () => {
  const reports: Array<{ done?: number; total?: number; message?: string }> = [];
  const onEvent = bindEngineEvents(state, makeHooks(reports), 'list.answer');
  onEvent({ id: 'r1', t: 'progress', stage: 'list.answer', done: 3, total: 10, msg: '第 3 页' });
  assert.equal(reports[0]?.done, 3);
  assert.equal(reports[0]?.total, 10);
});
