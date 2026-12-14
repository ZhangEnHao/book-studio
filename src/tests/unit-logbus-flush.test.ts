/**
 * 回归测试：日志写入后应尽快出现在磁盘文件里。
 *
 * 真实故障（2026-12-14）：跑了一轮 19 分钟的任务，`app-20261214.jsonl` 始终是 0 字节。
 * 原因是 write stream 的缓冲没有 flush：任务运行期间磁盘上没有内容，
 * 进程被强杀时整轮日志全部丢失——正是排查最需要它的时候。
 *
 * 编码的是「外部可观察行为」：append 之后，文件里应该读得到那一行。
 * 不涉及内部实现（不看缓冲大小、不看 flush 时机细节）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { LogBus } from '../host/logbus.js';

function tempDir(prefix = 'zhihu-logflush-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function todayStamp(): string {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

test('LogBus：写日志后，文件里立刻能读到这一条', () => {
  const dir = tempDir();
  const bus = new LogBus(dir, 100);
  try {
    bus.append('info', '第一条应该马上落盘', { source: 'test' });

    const file = path.join(dir, `app-${todayStamp()}.jsonl`);
    const content = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    assert.ok(content.includes('第一条应该马上落盘'), `日志没有落盘，文件内容为：${JSON.stringify(content)}`);
  } finally {
    bus.close();
  }
});

test('LogBus：连续写多条，未关闭前都能读到（进程被强杀也不该丢）', () => {
  const dir = tempDir();
  const bus = new LogBus(dir, 100);
  try {
    for (let i = 0; i < 5; i += 1) bus.append('info', `第 ${i} 条`, { source: 'test' });

    const file = path.join(dir, `app-${todayStamp()}.jsonl`);
    const content = fs.readFileSync(file, 'utf8');
    for (let i = 0; i < 5; i += 1) {
      assert.ok(content.includes(`第 ${i} 条`), `缺少第 ${i} 条，文件内容：${JSON.stringify(content)}`);
    }
  } finally {
    bus.close();
  }
});
