/**
 * 包侧：浏览器路径的请求间隔由「服务器反馈」决定，而不是固定 REQUEST_DELAY。
 *
 * 真实数据（2026-12-14 16:08，账号「常明」167 篇）：
 *   取正文 703.4s / 167 篇 = 4.21 s/条
 *   session._sleep 每次固定 sleep(REQUEST_DELAY=2.0 + 抖动) → 约一半时间是纯等待。
 *
 * 设计分工（这条测试锁的就是它）：
 *   - `_sleep` 只**读**当前间隔（睡不睡不该由睡眠自己决定）；
 *   - `api()` 在成功/风控/限流时**反馈**，间隔因此收紧或拉长。
 *
 * 本机沙箱内 spawnSync 调 Python 返回 EPERM，故 skip；同组断言另有直接执行验证。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(here, '..', '..');
const PACK_DIR = path.join(PROJECT_ROOT, 'packs', 'zhihu-spyder');

let lastProbeError = '';
function pythonCommand(): string | null {
  for (const candidate of [process.env.ZHIHU_STUDIO_PYTHON || 'python', 'python3', 'py']) {
    const probe = spawnSync(candidate, ['-c', 'import sys; sys.stdout.write("ok")'], { encoding: 'utf8' });
    if (probe.status === 0 && (probe.stdout ?? '').includes('ok')) return candidate;
    if (probe.error) lastProbeError = probe.error.message;
  }
  return null;
}

const PYTHON = pythonCommand();
const SKIP = PYTHON ? false : `没有可用的 Python${lastProbeError ? `（最后一个错误：${lastProbeError}）` : ''}`;

const STUB = `
import sys, types
fake = types.ModuleType('playwright')
sync_api = types.ModuleType('playwright.sync_api')
class _FakePW:
    def start(self): return self
    def stop(self): return None
sync_api.sync_playwright = lambda: _FakePW()
fake.sync_api = sync_api
sys.modules['playwright'] = fake
sys.modules['playwright.sync_api'] = sync_api
sys.path.insert(0, '.')
sys.path.insert(0, 'vendor')
import pacer as pacer_mod
import session
`;

function runPython(body: string): string {
  const run = spawnSync(PYTHON as string, ['-c', `${STUB}${body}`], {
    encoding: 'utf8',
    cwd: PACK_DIR,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  assert.equal(run.status, 0, `Python 脚本失败：${run.stderr}`);
  return (run.stdout ?? '').trim();
}

test('浏览器路径：_sleep 读 pacer 当前值，不再固定 2 秒', { skip: SKIP }, () => {
  const out = runPython(`
s = session.ZhihuSession.__new__(session.ZhihuSession)
s.pacer = pacer_mod.Pacer(initial_ms=2000, min_ms=400, max_ms=8000)
slept = []
pacer_mod.time.sleep = lambda seconds: slept.append(round(seconds, 3))
s._sleep(1)
print('slept_times', len(slept))
print('under_2s', slept[0] < 2.0)
`);
  const [sleptTimes, under] = out.split('\n');
  assert.equal(sleptTimes, 'slept_times 1');
  // 初始 2000ms + 抖动(0~0.6s) 必然 >= 2.0s：这一步证明「未收紧时保持原样」
  assert.equal(under, 'under_2s False');
});

test('浏览器路径：pacer 收紧后，_sleep 的实际等待跟着变短，但停在当前累积疲劳下限', { skip: SKIP }, () => {
  const out = runPython(`
s = session.ZhihuSession.__new__(session.ZhihuSession)
s.pacer = pacer_mod.Pacer(initial_ms=2000, min_ms=400, max_ms=8000)
slept = []
session.random.uniform = lambda a, b: 0.0  # 去掉抖动，只比节奏器间隔
pacer_mod.time.sleep = lambda seconds: slept.append(seconds)
s._sleep(1)
first = slept[-1]
# 模拟连续成功（api() 成功分支会这么做）
for _ in range(6):
    s.pacer.on_success(100)
s._sleep(1)
last = slept[-1]
print('interval_after', s.pacer.current_ms())
print('shorter', last < first)
`);
  const [interval, shorter] = out.split('\n');
  // 2000×0.92^6≈1210，但累积疲劳下限在第 2 次 acquire 后已抬到 1409：
  // 连续成功只能收紧到 1409，不再像旧版那样冲到 400ms 撞风控
  assert.equal(interval, 'interval_after 1409');
  assert.equal(shorter, 'shorter True');
});

test('浏览器路径：风控 403 让间隔立刻变长并进入冷却', { skip: SKIP }, () => {
  const out = runPython(`
s = session.ZhihuSession.__new__(session.ZhihuSession)
s.pacer = pacer_mod.Pacer(initial_ms=1000, min_ms=200, max_ms=8000, relax_ratio=2)
before = s.pacer.current_ms()
s.pacer.on_throttle(403)
print(before, s.pacer.current_ms(), s.pacer.in_cooldown)
`);
  assert.equal(out, '1000 2500 True');
});
