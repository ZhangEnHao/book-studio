/**
 * 引擎包图标与登录文案的交付契约（包目录 → probePack → /api/info）。
 *
 * 用户看到的是「每个引擎自带图标与登录按钮文案」，而不是宿主里按站点写死的分支。
 * 这里通过 loadPacks + probePack 这条公开路径断言图标确实被读出来，
 * 同时锁住路径穿越与缺图标时的安全回落。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { DEFAULT_SETTINGS, PROJECT_ROOT } from '../host/config.js';
import { loadPacks, probePack } from '../host/engine/packs.js';

test('真实引擎包：清单里的图标被读成 data URL，并带上登录文案', async () => {
  const packs = loadPacks([path.join(PROJECT_ROOT, 'packs')]);
  const zhihu = packs.find((pack) => pack.manifest.id === 'zhihu-spyder');
  const demo = packs.find((pack) => pack.manifest.id === 'demo-offline');
  assert.ok(zhihu, '应发现 zhihu-spyder 引擎包');
  assert.ok(demo, '应发现 demo-offline 引擎包');

  const zhihuInfo = await probePack(zhihu!, DEFAULT_SETTINGS);
  const demoInfo = await probePack(demo!, DEFAULT_SETTINGS);

  assert.equal(zhihuInfo.loginLabel, '登录知乎');
  assert.match(zhihuInfo.iconUrl ?? '', /^data:image\/svg\+xml;base64,/, '知乎引擎图标应作为 SVG data URL 交付');
  assert.match(demoInfo.iconUrl ?? '', /^data:image\/svg\+xml;base64,/, '演示引擎图标应作为 SVG data URL 交付');
  const decoded = Buffer.from((zhihuInfo.iconUrl ?? '').split(',')[1] ?? '', 'base64').toString('utf8');
  assert.match(decoded, /<svg[\s>]/, '图标内容应为 SVG');
});

test('引擎图标：拒绝包外路径与不存在的图片，不把异常路径暴露给界面', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'book-studio-pack-icon-'));
  const packDir = path.join(dir, 'rogue');
  fs.mkdirSync(packDir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'outside.svg'), '<svg/>', 'utf8');
  const manifest = {
    id: 'rogue',
    name: '越界图标',
    version: '1.0.0',
    protocol: 1 as const,
    runtime: { command: ['{node}', 'engine.mjs'] },
    capabilities: { sources: [] as never[], features: [] as never[] },
  };

  const escape = { dir: packDir, manifest: { ...manifest, icon: '../outside.svg' } };
  const missing = { dir: packDir, manifest: { ...manifest, icon: 'not-there.svg' } };
  const safe = { dir: packDir, manifest: { ...manifest, icon: 'icon.svg' } };
  fs.writeFileSync(path.join(packDir, 'icon.svg'), '<svg/>', 'utf8');

  assert.equal((await probePack(escape, DEFAULT_SETTINGS)).iconUrl, undefined);
  assert.equal((await probePack(missing, DEFAULT_SETTINGS)).iconUrl, undefined);
  assert.match((await probePack(safe, DEFAULT_SETTINGS)).iconUrl ?? '', /^data:image\/svg\+xml;base64,/);
  fs.rmSync(dir, { recursive: true, force: true });
});
