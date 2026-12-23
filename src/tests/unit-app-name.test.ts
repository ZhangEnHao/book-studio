/**
 * 项目/工具rename 的公开入口断言：页面标题、顶栏品牌、命令行帮助。
 *
 * 用户只通过这三个入口看到工具叫什么；这里锁住「文集工作台 / book-studio」，
 * 防止以后加新引擎时旧项目名从页面或启动文案里冒出来。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

test('页面标题与顶栏品牌用新名称，不带知乎字样', () => {
  const html = fs.readFileSync(path.join(ROOT, 'dist', 'web', 'index.html'), 'utf8');
  assert.match(html, /<title>文集工作台<\/title>/);
  assert.doesNotMatch(html, /知乎文集工作台/);

  const mainJs = fs.readFileSync(path.join(ROOT, 'dist', 'web', 'main.js'), 'utf8');
  assert.match(mainJs, /文集工作台/);
  assert.doesNotMatch(mainJs, /book-studio/, '顶栏不再显示 book-studio');
  assert.doesNotMatch(mainJs, /知乎文集工作台/);
  assert.match(mainJs, /brand-icon/, '顶栏品牌前应带应用图标');
  assert.match(mainJs, /favicon\.png/, '顶栏图标复用应用图标');
});

test('命令行帮助显示新工具名，并保留原有选项', () => {
  // 用文件句柄而非 pipe 接输出：受限沙箱下子进程管道 stdio 会被拒绝
  const out = path.join(os.tmpdir(), `book-studio-help-${process.pid}.txt`);
  const fd = fs.openSync(out, 'w');
  try {
    const result = spawnSync(process.execPath, [path.join(ROOT, 'dist', 'host', 'main.js'), '--help'], {
      stdio: ['ignore', fd, 'ignore'],
    });
    assert.equal(result.status, 0, String(result.error ?? result.status));
    const stdout = fs.readFileSync(out, 'utf8');
    assert.match(stdout, /book-studio/);
    assert.match(stdout, /文集工作台/);
    assert.doesNotMatch(stdout, /知乎文集工作台/);
    assert.match(stdout, /--data-dir/);
  } finally {
    fs.closeSync(fd);
    fs.rmSync(out, { force: true });
  }
});
