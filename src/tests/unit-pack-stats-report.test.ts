/**
 * S3 包侧：stats 报文的形状约定（直接跑 runtime.py 里的 Sink）。
 *
 * 为什么测这里：所有 HTTP 请求与睡眠最终都汇到包内，宿主只能收到包上报的事实。
 * 报文形状一旦写错，宿主侧聚合会静默变成 0，而任务看起来完全正常——
 * 这是最难发现的一类错误，所以用真实 Python 执行来钉住。
 *
 * 与 unit-cover-render 同一套做法：本机没有 Python 就 skip，不伪装成通过。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(here, '..', '..');
const PACK_DIR = path.join(PROJECT_ROOT, 'packs', 'zhihu-spyder');

function pythonCommand(): string | null {
  for (const candidate of [process.env.ZHIHU_STUDIO_PYTHON || 'python', 'python3', 'py']) {
    const probe = spawnSync(candidate, ['-c', 'import sys; sys.stdout.write("ok")'], { encoding: 'utf8' });
    if (probe.status === 0 && (probe.stdout ?? '').includes('ok')) return candidate;
    // 沙箱下可能是 EPERM（不是脚本写错）：记下来，别让 skip 变成无声的通过
    if (probe.error) lastProbeError = probe.error.message;
  }
  return null;
}

let lastProbeError = '';
const PYTHON = pythonCommand();
const SKIP = PYTHON ? false : `没有可用的 Python${lastProbeError ? `（最后一个错误：${lastProbeError}）` : ''}`;

function runPython(script: string): string {
  const run = spawnSync(PYTHON as string, ['-c', script], {
    encoding: 'utf8',
    cwd: PACK_DIR,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  assert.equal(run.status, 0, `Python 脚本失败：${run.stderr}`);
  return (run.stdout ?? '').trim();
}

test('S3 包侧：Sink.stats 产出 t=stats 且字段名与宿主约定一致', { skip: SKIP }, () => {
  const out = runPython(`
import json, sys
sys.path.insert(0, '.')
import runtime

class FakeConn:
    def __init__(self):
        self.lines = []
    def sendall(self, data):
        self.lines.append(data.decode('utf-8'))

conn = FakeConn()
sink = runtime.Sink(conn, 'req-1')
sink.stats(ms=320, sleep_ms=2000, status=200, bytes_=1536, url='https://example.com/a', kind='image')
print(conn.lines[0].strip())
`);
  const payload = JSON.parse(out) as Record<string, unknown>;
  assert.equal(payload['t'], 'stats');
  assert.equal(payload['id'], 'req-1');
  const req = payload['req'] as Record<string, unknown>;
  // 宿主侧读的是 req.ms / req.sleepMs / req.status / req.bytes
  assert.equal(req['ms'], 320);
  assert.equal(req['sleepMs'], 2000);
  assert.equal(req['status'], 200);
  assert.equal(req['bytes'], 1536);
  assert.equal(req['kind'], 'image');
});

test('S3 包侧：字段缺失也能发出（不因观测失败而抛错）', { skip: SKIP }, () => {
  const out = runPython(`
import json, sys
sys.path.insert(0, '.')
import runtime

class FakeConn:
    def __init__(self):
        self.lines = []
    def sendall(self, data):
        self.lines.append(data.decode('utf-8'))

conn = FakeConn()
sink = runtime.Sink(conn, 'req-2')
sink.stats()
print(conn.lines[0].strip())
`);
  const payload = JSON.parse(out) as Record<string, unknown>;
  assert.equal(payload['t'], 'stats');
  const req = payload['req'] as Record<string, unknown>;
  assert.equal(req['ms'], 0);
  assert.equal(req['sleepMs'], 0);
  assert.equal(req['status'], 0);
  assert.equal(req['bytes'], 0);
});
