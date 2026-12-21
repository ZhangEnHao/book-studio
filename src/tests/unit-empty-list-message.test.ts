/**
 * 「一条都没抓到」时，错误信息必须说清原因（2026-12-14 用户遇到）。
 *
 * 真实场景：作者主页显示「回答 0 / 文章 0」，列表抓到 0 条，
 * 任务报错说「检查时间/数量过滤条件」——用户会以为是自己设置错了，
 * 实际上这个人根本没有公开内容。错误信息必须能区分这两种情况。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { emptyListMessage } from '../host/pipeline/stages.js';

test('作者本来就没有内容时，直接说明，不要让人去查过滤条件', () => {
  const message = emptyListMessage({ screenName: '异乡人', answersCount: 0, articlesCount: 0 }, false);
  assert.ok(message.includes('异乡人'), `应点名作者，实际：${message}`);
  assert.ok(message.includes('没有公开内容') || message.includes('没有内容'), `应说明作者没有内容，实际：${message}`);
  assert.ok(!message.includes('过滤条件'), `不该让用户去查过滤条件，实际：${message}`);
});

test('作者有内容、确实设了过滤条件时，才提示检查过滤条件', () => {
  const message = emptyListMessage(
    { screenName: '张三', answersCount: 120, articlesCount: 8 },
    false,
    { top: 10, days: null, since: null, until: null, limit: null },
  );
  assert.ok(message.includes('过滤'), `应提示过滤条件，实际：${message}`);
});

test('作者有内容但没设过滤条件时，提示清单没抓到，不要甩锅给用户设置', () => {
  const message = emptyListMessage({ screenName: '小乐', answersCount: 67, articlesCount: 0 }, false, {});
  assert.ok(!message.includes('过滤条件'), `不该让用户去查过滤条件，实际：${message}`);
  assert.ok(message.includes('清单没抓到'), `应说明清单没抓到，实际：${message}`);
  assert.ok(message.includes('浏览器'), `应引导改用浏览器，实际：${message}`);
});

test('离线重排缺清单时提示先联网跑一次', () => {
  const message = emptyListMessage({ screenName: '李四', answersCount: 10, articlesCount: 0 }, true);
  assert.ok(message.includes('联网'), `离线应提示先联网，实际：${message}`);
});
