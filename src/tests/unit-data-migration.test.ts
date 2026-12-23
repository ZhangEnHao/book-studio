/** 默认目录改为 book-studio：首次启动自动把旧 zhihu-studio 的数据与作品迁过去。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ConfigStore } from '../host/config.js';

test('首次使用 book-studio 默认目录时，自动迁移旧 zhihu-studio 的设置、任务与作品', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'book-studio-migrate-'));
  const saved = new Map<string, string | undefined>();
  for (const key of ['LOCALAPPDATA', 'BOOK_STUDIO_DATA', 'ZHIHU_STUDIO_DATA']) saved.set(key, process.env[key]);
  try {
    process.env.LOCALAPPDATA = base;
    delete process.env.BOOK_STUDIO_DATA;
    delete process.env.ZHIHU_STUDIO_DATA;

    const legacy = path.join(base, 'zhihu-studio');
    fs.mkdirSync(path.join(legacy, 'output', '治雨', '_store'), { recursive: true });
    fs.writeFileSync(
      path.join(legacy, 'settings.json'),
      JSON.stringify({ theme: 'dark', themeExplicit: true, defaultImageMode: 'original', outputDir: path.join(legacy, 'output') }),
      'utf8',
    );
    fs.writeFileSync(path.join(legacy, 'tasks.json'), JSON.stringify([{ id: 't1', target: '治雨' }]), 'utf8');
    fs.writeFileSync(path.join(legacy, 'output', '治雨', '_store', 'source.json'), '{"token":"1720252828"}', 'utf8');

    const config = new ConfigStore();
    assert.equal(path.basename(config.paths.dataDir), 'book-studio');
    assert.equal(config.get().theme, 'dark', '深色主题不能被迁移弄丢');
    assert.equal(config.get().outputDir, path.join(config.paths.dataDir, 'output'), '作品目录应指向新目录');
    assert.ok(config.migrationNotice?.includes('book-studio'), '应说明已迁移');
    assert.deepEqual(
      JSON.parse(fs.readFileSync(path.join(config.paths.tasksFile), 'utf8')),
      [{ id: 't1', target: '治雨' }],
      '旧任务应完整迁入',
    );
    assert.ok(
      fs.existsSync(path.join(config.paths.outputDir, '治雨', '_store', 'source.json')),
      '旧作品与缓存应完整迁入',
    );
    assert.ok(fs.existsSync(path.join(legacy, 'settings.json')), '旧目录保留作备份，不删除');

    // 第二次启动幂等，不报错也不覆盖用户在新目录里的修改
    config.update({ theme: 'light' });
    const again = new ConfigStore();
    assert.equal(again.get().theme, 'light');
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
