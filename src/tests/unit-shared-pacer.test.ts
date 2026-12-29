/**
 * 包内节奏器接入全局协调器（档 3 纵向切片 3）。
 *
 * 用真实 Python 解释器（probePython 找到的）跑 pacer.py，连到真实 Node 协调器，
 * 验证两条驱动路径共用的同一个 Pacer 在协调器模式下不再各自为政。
 * 没有协调器环境变量时必须完全保持旧行为（向后兼容演示包/旧包）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawn } from 'node:child_process';

import { PROJECT_ROOT } from '../host/config.js';
import { probePython } from '../host/engine/packs.js';
import { RequestCoordinator, type CoordinatorReply } from '../host/engine/coordinator.js';

const PYTHON = await probePython('python');

async function runPython(script: string, env: Record<string, string> = {}): Promise<{ stdout: string; stderr: string; code: number | null }> {
  // 受限沙箱禁止管道 stdio：与项目其它子进程一致，用文件描述符收集输出
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'zhihu-pacer-test-'));
  const outFile = path.join(dir, 'out.txt');
  const errFile = path.join(dir, 'err.txt');
  const outFd = fs.openSync(outFile, 'w');
  const errFd = fs.openSync(errFile, 'w');
  try {
    const code = await new Promise<number | null>((resolve) => {
      const child = spawn(PYTHON.path, ['-c', script], {
        cwd: path.join(PROJECT_ROOT, 'packs', 'zhihu-spyder'),
        windowsHide: true,
        env: { ...process.env, ...env },
        stdio: ['ignore', outFd, errFd],
      });
      child.on('close', (status) => resolve(status));
      child.on('error', () => resolve(null));
    });
    return {
      stdout: fs.readFileSync(outFile, 'utf8'),
      stderr: fs.readFileSync(errFile, 'utf8'),
      code,
    };
  } finally {
    fs.closeSync(outFd);
    fs.closeSync(errFd);
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

test('两个 Python 进程连同一协调器时 acquire 被错开，403 反馈全员生效', { skip: !PYTHON.ok, timeout: 30000 }, async () => {
  const coordinator = new RequestCoordinator({ initialMs: 400, minMs: 400, maxMs: 12000 });
  await coordinator.start();
  const env = { ...coordinator.env(), ZHIHU_STUDIO_RUN_ID: 'run-py' };
  const preamble = 'import json, os, pacer; p = pacer.Pacer(initial_ms=400, min_ms=400)';
  try {
    const [a, b] = await Promise.all([
      runPython(`${preamble}; print(json.dumps({"wait": p.acquire(), "interval": p.current_seconds()}))`, { ...env, ZHIHU_STUDIO_RUN_ID: 'run-a' }),
      runPython(`${preamble}; print(json.dumps({"wait": p.acquire(), "interval": p.current_seconds()}))`, { ...env, ZHIHU_STUDIO_RUN_ID: 'run-b' }),
    ]);
    assert.equal(a.code, 0, a.stderr);
    assert.equal(b.code, 0, b.stderr);
    const wa = JSON.parse(a.stdout.trim()) as { wait: number; interval: number };
    const wb = JSON.parse(b.stdout.trim()) as { wait: number; interval: number };
    const waits = [wa.wait, wb.wait].sort((x, y) => x - y);
    assert.ok(waits[0] < 0.1, `第一个应可立即发，实际 ${waits[0]}s`);
    assert.ok(waits[1] >= 0.3, `第二个至少等一个间隔，实际 ${waits[1]}s`);

    const throttled = await runPython(`${preamble}; p.on_throttle(403); print(p.current_ms())`, { ...env, ZHIHU_STUDIO_RUN_ID: 'run-a' });
    assert.equal(throttled.code, 0, throttled.stderr);
    assert.ok(Number(throttled.stdout.trim()) > 400, `403 后间隔应变长，实际 ${throttled.stdout.trim()}`);
    const observed = await runPython(`${preamble}; p.acquire(); print(p.current_ms())`, { ...env, ZHIHU_STUDIO_RUN_ID: 'run-b' });
    assert.equal(observed.code, 0, observed.stderr);
    assert.ok(Number(observed.stdout.trim()) > 400, `另一进程应看到全局退让，实际 ${observed.stdout.trim()}`);
  } finally {
    await coordinator.close();
  }
});

test('两个引擎包的 pacer.py 是同一份实现，新引擎直接复制即可', () => {
  const zhihu = fs.readFileSync(path.join(PROJECT_ROOT, 'packs', 'zhihu-spyder', 'pacer.py'), 'utf8');
  const xueqiu = fs.readFileSync(path.join(PROJECT_ROOT, 'packs', 'xueqiu-spyder', 'pacer.py'), 'utf8');
  assert.equal(xueqiu, zhihu, '知乎与雪球必须共用同一套节奏策略，避免改了一处忘了另一处');
  assert.match(zhihu, /FATIGUE_RATIO/, '应包含累积疲劳曲线');
  assert.match(zhihu, /on_risk/, '应支持静默风控上报');
});

test('累积疲劳与风控冷却：TS 协调器与 Python 本地 Pacer 的轨迹逐项一致', { skip: !PYTHON.ok, timeout: 20000 }, async () => {
  // 宿主的全局协调器与包内本地兜底必须同策略，否则「单任务/多任务」快慢会打架
  const coordinator = new RequestCoordinator({ initialMs: 1000, minMs: 400, maxMs: 30000 });
  await coordinator.start();
  try {
    const ts: number[] = [];
    for (let i = 0; i < 60; i += 1) {
      const acquired = coordinator['acquire']('run-ts') as CoordinatorReply;
      ts.push(acquired.intervalMs ?? 0);
      if (i === 25) coordinator['report']({ token: coordinator.authToken, cmd: 'report', runId: 'run-ts', status: 403 });
      else coordinator['report']({ token: coordinator.authToken, cmd: 'report', runId: 'run-ts', status: 200, elapsedMs: 100 });
    }
    const cleanEnv: Record<string, string> = {};
    for (const key of Object.keys(process.env)) {
      if (!key.startsWith('ZHIHU_STUDIO_COORDINATOR_') && key !== 'ZHIHU_STUDIO_RUN_ID') {
        cleanEnv[key] = process.env[key] ?? '';
      }
    }
    const py = await runPython(`
import json, pacer
pacer.time.sleep = lambda s: None  # 只比间隔计算，不真的睡 60 次
p = pacer.Pacer(initial_ms=1000, min_ms=400, max_ms=30000)
seq = []
for i in range(60):
    p.acquire()
    seq.append(p.current_ms())
    if i == 25:
        p.on_throttle(403)
    else:
        p.on_success(100)
print(json.dumps(seq))
`, cleanEnv);
    assert.equal(py.code, 0, py.stderr);
    const pySeq = JSON.parse(py.stdout.trim()) as number[];
    assert.deepEqual(ts, pySeq, '两条路径的间隔轨迹应完全一致');
    assert.ok(ts[0] > ts[5], '前几次成功应有限收紧');
    assert.ok(ts[55] > ts[5], '累计请求多了以后下限应抬高（累积疲劳）');
    assert.ok(ts[26] > ts[25] * 2, '403 应立即大幅退让');
    assert.ok(ts[27] >= Math.trunc(ts[26] * 0.85), '冷却期不得加速');
  } finally {
    await coordinator.close();
  }
});

test('静默风控（200 空正文/567）经协调器让所有引擎同步冷却，连续风控指数退避', { skip: !PYTHON.ok, timeout: 20000 }, async () => {
  const coordinator = new RequestCoordinator({ initialMs: 1000, minMs: 400, maxMs: 30000 });
  await coordinator.start();
  const env = { ...coordinator.env(), ZHIHU_STUDIO_RUN_ID: 'run-risk' };
  const preamble = 'import json, pacer; pacer.time.sleep = lambda s: None; p = pacer.Pacer(initial_ms=1000, min_ms=400, max_ms=30000)';
  try {
    const first = await runPython(`${preamble}; p.acquire(); p.on_risk(); print(p.current_ms(), p.in_cooldown)`, { ...env, ZHIHU_STUDIO_RUN_ID: 'run-a' });
    assert.equal(first.code, 0, first.stderr);
    assert.equal(first.stdout.trim(), '2500 True', '静默风控立刻 ×2.5 并进入冷却');

    // 另一进程看到全员退让，且继续 on_risk 时指数退避
    const second = await runPython(`${preamble}; p.acquire(); p.on_risk(); print(p.current_ms(), p.in_cooldown)`, { ...env, ZHIHU_STUDIO_RUN_ID: 'run-b' });
    assert.equal(second.code, 0, second.stderr);
    const [interval, cooldown] = second.stdout.trim().split(' ');
    assert.ok(Number(interval) >= 6250, `连续风控应继续指数退避，实际 ${interval}`);
    assert.equal(cooldown, 'True');

    assert.equal(RequestCoordinator.isThrottleStatus(567), true, '雪球 567 属于风控状态码');
  } finally {
    await coordinator.close();
  }
});

test('没有协调器时 Pacer 保持原有本地行为', { skip: !PYTHON.ok, timeout: 15000 }, async () => {
  const clean: Record<string, string> = {};
  for (const key of Object.keys(process.env)) {
    if (!key.startsWith('ZHIHU_STUDIO_COORDINATOR_') && key !== 'ZHIHU_STUDIO_RUN_ID') {
      clean[key] = process.env[key] ?? '';
    }
  }
  const result = await runPython(
    'import pacer; p = pacer.Pacer(initial_ms=1000, min_ms=400, max_ms=12000); '
    + 'assert p.current_ms() == 1000; '
    + 'p.on_throttle(403); assert p.current_ms() > 1000; '
    + 'p.on_success(10); print("ok")',
    clean,
  );
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'ok');
});
