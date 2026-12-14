/**
 * 主题「跟随系统」的行为约束（2026-12-14 用户要求新增并作为默认）。
 *
 * 三条外部行为：
 * 1. 默认值是 system；
 * 2. system 时按系统偏好解析成 light 或 dark（而不是把 "system" 直接写到 data-theme）；
 * 3. 系统偏好变化时要跟着变（不能只在启动读一次）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { DEFAULT_SETTINGS } from '../host/config.js';
import { resolveTheme } from '../web/theme.js';

test('主题默认跟随系统', () => {
  assert.equal(DEFAULT_SETTINGS.theme, 'system');
});

test('system 按系统偏好解析：偏好深色则深色', () => {
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');
});

test('显式选择不受系统影响', () => {
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('dark', false), 'dark');
});
