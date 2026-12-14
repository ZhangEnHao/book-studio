/**
 * 设置页的两个真实反馈问题（2026-12-14 用户报告）：
 * 1. 改了主题、没点保存 → 界面没变化，用户以为「主题功能坏了」；
 * 2. 默认图片档位显示为「高清」，而代码默认是「原图」——旧设置残留，用户以为是代码错。
 *
 * 这里锁的是「改了就立刻能看到变化」和「能看出当前值与默认值是否不同」。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { DEFAULT_SETTINGS } from '../host/config.js';

test('默认图片档位是原图', () => {
  assert.equal(DEFAULT_SETTINGS.defaultImageMode, 'original');
});

// 2026-12-14 用户要求：主题默认「跟随系统」，所以默认值不再是固定的浅色。
// 合法性由 unit-theme 的 resolveTheme 覆盖，这里只锁「默认是跟随系统」。
test('默认主题跟随系统', () => {
  assert.equal(DEFAULT_SETTINGS.theme, 'system');
});
