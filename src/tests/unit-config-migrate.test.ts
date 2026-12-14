/**
 * 旧设置残留的迁移（2026-12-14 用户报告：「默认图片档位应该为原图，现在怎么高清了」）。
 *
 * 原因：早期版本默认是「高清」，后来默认改成「原图」，但已经写进 settings.json 的旧值
 * 不会被覆盖——用户看到的永远是高清，且他会认为这是代码 bug。
 *
 * 约束：只迁移「旧默认值」这一种情况；用户之后手动选高清，必须被尊重。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { ConfigStore } from '../host/config.js';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'zhihu-config-migrate-'));
}

test('旧设置里的「高清」会被迁移成「原图」，并写回文件', () => {
  const dir = tempDir();
  fs.writeFileSync(
    path.join(dir, 'settings.json'),
    JSON.stringify({ defaultImageMode: 'hd', theme: 'light' }),
    'utf8',
  );

  const config = new ConfigStore(dir);
  assert.equal(config.get().defaultImageMode, 'original', '旧默认值应迁移为原图');

  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')) as {
    defaultImageMode?: string;
  };
  assert.equal(saved.defaultImageMode, 'original', '迁移结果要落盘，否则每次启动都会再迁移一次');
});

test('用户显式选择的「无图」不会被迁移', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ defaultImageMode: 'none' }), 'utf8');

  const config = new ConfigStore(dir);
  assert.equal(config.get().defaultImageMode, 'none', '只有旧默认值（hd）才迁移');
});

test('已经是「原图」时保持不变', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ defaultImageMode: 'original' }), 'utf8');

  const config = new ConfigStore(dir);
  assert.equal(config.get().defaultImageMode, 'original');
});

/**
 * 主题的旧默认值是「浅色」（「跟随系统」是 2026-12-14 才加的）。
 * 用户设置文件里如果躺着 light，那是当年写进去的默认值，不是他选的——
 * 界面上就会一直显示「浅色」，而他以为默认是「跟随系统」。
 */
test('旧设置里的「浅色」（没被亲手选过）迁移为「跟随系统」，并写回文件', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ theme: 'light' }), 'utf8');

  const config = new ConfigStore(dir);
  assert.equal(config.get().theme, 'system', '旧默认值应迁移为跟随系统');

  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')) as { theme?: string };
  assert.equal(saved.theme, 'system', '迁移结果要落盘');

  // 重启一次不能再变（否则每次启动都要迁移一遍）
  assert.equal(new ConfigStore(dir).get().theme, 'system');
});

test('用户亲手选过的「浅色」不会被迁移', () => {
  const dir = tempDir();
  fs.writeFileSync(
    path.join(dir, 'settings.json'),
    JSON.stringify({ theme: 'light', themeExplicit: true }),
    'utf8',
  );

  assert.equal(new ConfigStore(dir).get().theme, 'light', '亲手选的浅色必须被尊重');
});

test('亲手选过主题之后，重启不会把浅色改回跟随系统', () => {
  const dir = tempDir();
  const config = new ConfigStore(dir);
  config.update({ theme: 'light' });
  assert.equal(config.get().theme, 'light');
  assert.equal(new ConfigStore(dir).get().theme, 'light', '存过选择就要一直算数');
});

test('「深色」不是旧默认值，不会被迁移', () => {
  const dir = tempDir();
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ theme: 'dark' }), 'utf8');
  assert.equal(new ConfigStore(dir).get().theme, 'dark');
});
