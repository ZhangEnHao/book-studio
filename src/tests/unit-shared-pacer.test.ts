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
import { RequestCoordinator } from '../host/engine/coordinator.js';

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
