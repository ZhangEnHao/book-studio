/**
 * 包侧：自适应节奏 + 「接口已被判定不可用」时不再逐篇试探。
 *
 * 这两条是「更快且更不容易被封」的全部依据，所以必须钉住：
 * - 节奏由反馈决定：连续成功收紧、压力信号拉长、夹在上下限内；
 * - 一旦接口被判不可用，后续正文不再逐篇白探（每篇省一次注定失败的请求）。
 *
 * 与 unit-cover-render 同一套做法：本机跑不了 Python 就 skip，并把原因写进报告。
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

function runPython(script: string): string {
  const run = spawnSync(PYTHON as string, ['-c', script], {
    encoding: 'utf8',
    cwd: PACK_DIR,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  assert.equal(run.status, 0, `Python 脚本失败：${run.stderr}`);
  return (run.stdout ?? '').trim();
}

test('节奏器：连续成功收紧到下限，403/429 拉长，404 不理会', { skip: SKIP }, () => {
  const out = runPython(`
import sys
sys.path.insert(0, '.')
from pacer import Pacer

p = Pacer(initial_ms=2000, min_ms=400, max_ms=8000, tighten_ratio=0.8, relax_ratio=2.0)
seq = [p.current_ms()]
for _ in range(6):
    p.on_success(150)
    seq.append(p.current_ms())
print('tighten', seq)
p.on_throttle(403); print('after403', p.current_ms())
p.on_throttle(404); print('after404', p.current_ms(), 'throttles', p.throttle_count())
print('flags', [Pacer.is_throttle_status(c) for c in (403, 429, 500, 404, 200)])
`);
  const lines = out.split('\n');
  // 1600,1280,1024,819,655,524,419 之后撞下限 400
  assert.equal(lines[0], 'tighten [2000, 1600, 1280, 1024, 819, 655, 524]');
  assert.equal(lines[1], 'after403 1048');
  // 404 不算压力：间隔不变，计数仍是 1
  assert.equal(lines[2], 'after404 1048 throttles 1');
  assert.equal(lines[3], 'flags [True, True, True, False, False]');
});

test('节奏器：慢响应触发退让', { skip: SKIP }, () => {
  const out = runPython(`
import sys
sys.path.insert(0, '.')
from pacer import Pacer
p = Pacer(initial_ms=1000, min_ms=200, max_ms=8000, slow_ms=1500, relax_ratio=1.5)
p.on_success(200)
fast = p.current_ms()
p.on_success(3000)
print(fast, p.current_ms())
`);
  const [fast, slow] = out.split(' ').map(Number);
  assert.ok(slow > fast, '慢响应应让间隔变大');
});

test('正文：接口判为不可用后不再逐篇试探', { skip: SKIP }, () => {
  const out = runPython(`
import sys
sys.path.insert(0, '.')
import http_driver as hd

class Sink:
    def log(self, *a, **k): pass
    def progress(self, *a, **k): pass
    def stats(self, **k): pass

class Probe(hd.HttpDriver):
    def __init__(self, *a, **k):
        super().__init__(*a, **k)
        self.json_calls = 0
        self.html_calls = 0
    def _get_json(self, url, retries=None):
        self.json_calls += 1
        raise hd.SignatureRequired('403')
    def _get_html(self, url, retries=None):
        self.html_calls += 1
        return '<html><div class="RichText">hello</div></html>'

d = Probe(Sink(), cookie='z_c0=x')
for i in range(3):
    try:
        d.item_detail('answer', str(i), 'https://x/%d' % i)
    except Exception:
        pass
print(d.json_calls, d.html_calls)
`);
  // 3 篇里只探 1 次接口（第一篇确认不可用），之后直接 SSR
  assert.equal(out, '1 3');
});

test('HTML 403：不重试，直接判定需要登录/签名（省掉 24s+36s 空等）', { skip: SKIP }, () => {
  const out = runPython(`
import sys, urllib.error, urllib.request
sys.path.insert(0, '.')
import http_driver as hd

class Sink:
    def log(self, *a, **k): pass
    def progress(self, *a, **k): pass
    def stats(self, **k): pass

d = hd.HttpDriver(Sink(), cookie='z_c0=x', delay=0, retries=3)
calls = []
def fake_urlopen(req, timeout=None):
    calls.append(req.full_url)
    raise urllib.error.HTTPError(req.full_url, 403, 'Forbidden', {}, None)
urllib.request.urlopen = fake_urlopen
slept = []
d.time.sleep = lambda seconds: slept.append(seconds)
raised = ''
try:
    d._get_html('https://x/list?page=1')
except hd.SignatureRequired as exc:
    raised = type(exc).__name__
print('calls', len(calls), 'sleeps', len(slept), 'raised', raised)
`);
  // 403 是登录/风控信号，重试同一页只会白等；当前真实日志里这一等就是 24.4s + 36.8s
  assert.equal(out, 'calls 1 sleeps 0 raised SignatureRequired');
});
