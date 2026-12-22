/**
 * HTTP 抓取吞吐：不抬高账号请求频率的前提下，省掉重复握手、重复图片与串行等待。
 *
 * 三条外部可观察事实（都用本机线程/假驱动，不联网）：
 * 1) 同一线程对同一主机的连续请求只建立一条连接（keep-alive 真生效）；
 * 2) 图片命名按 URL 哈希：同一张图跨条目只存一份，命中缓存不再请求；
 * 3) imageConcurrency=4 时 4 张图并行下载，明显快于串行（且 URL 重复只下一次）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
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
    // 继承 / 忽略 stdio，不走管道：受限环境（含本机沙箱）会拒绝管道子进程。
    const probe = spawnSync(candidate, ['-c', 'import sys; assert sys.version_info >= (3, 10)'], { stdio: 'ignore' });
    if (probe.status === 0) return candidate;
    if (probe.error) lastProbeError = probe.error.message;
  }
  return null;
}

const PYTHON = pythonCommand();
const SKIP = PYTHON ? false : `没有可用的 Python${lastProbeError ? `（最后一个错误：${lastProbeError}）` : ''}`;

let runCounter = 0;
function runPython(script: string): string {
  // 继承 stdio + 文件取结果：受限环境禁止 Node 给 Python 开管道，不能靠 stdout 捕获。
  const probeDir = path.join(PROJECT_ROOT, '.probe');
  fs.mkdirSync(probeDir, { recursive: true });
  const outFile = path.join(probeDir, `http-throughput-${process.pid}-${(runCounter += 1)}.txt`);
  fs.rmSync(outFile, { force: true });
  const run = spawnSync(PYTHON as string, ['-c', script], {
    stdio: 'inherit',
    cwd: PACK_DIR,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', ZHIHU_TEST_OUT: outFile },
  });
  assert.equal(run.status, 0, `Python 脚本失败（${run.error?.message ?? `退出码 ${run.status}`}）`);
  try {
    return fs.readFileSync(outFile, 'utf8').trim();
  } finally {
    fs.rmSync(outFile, { force: true });
  }
}

test('HTTP 连接复用：同线程对同一主机的 3 次请求只用 1 条连接', { skip: SKIP }, () => {
  const out = runPython(`
import os, sys, threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
sys.path.insert(0, '.')
import http_driver as hd

connections = [0]
class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def setup(self):
        connections[0] += 1
        super().setup()
    def do_GET(self):
        body = b'x' * 128
        self.send_response(200)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def log_message(self, *args):
        pass

server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
server.daemon_threads = True
threading.Thread(target=server.serve_forever, daemon=True).start()
port = server.server_address[1]

class Sink:
    def log(self, *a, **k): pass
    def progress(self, *a, **k): pass
    def stats(self, **k): pass

d = hd.HttpDriver(Sink(), cookie='z_c0=x', timeout=5)
d._proxies = {}
url = 'http://127.0.0.1:%d/keepalive' % port
s1, b1 = d._request(url, for_json=False, retries=1, kind='detail')
s2, b2 = d._request(url, for_json=False, retries=1, kind='detail')
s3, b3 = d._request(url, for_json=False, retries=1, kind='image')
with open(os.environ['ZHIHU_TEST_OUT'], 'w', encoding='utf-8') as out:
    out.write('%s %s %s %d %d %d %d' % (s1, s2, s3, len(b1), len(b2), len(b3), connections[0]))
d.close()
server.shutdown()
server.server_close()
`);
  assert.equal(out, '200 200 200 128 128 128 1');
});

test('图片吞吐：URL 去重、跨条目缓存命中、并发 4 明显快于串行', { skip: SKIP }, () => {
  const out = runPython(`
import json, os, shutil, sys, time
sys.path.insert(0, '.')
import adapter as adapter_module

class Sink:
    def log(self, *a, **k): pass
    def progress(self, *a, **k): pass

class FakeDriver:
    def __init__(self, delay):
        self.delay = delay
        self.calls = []
    def fetch_binary(self, url, referer=''):
        self.calls.append(url)
        time.sleep(self.delay)
        return b'img' * 400

binding = adapter_module.Adapter(Sink())
urls = ['https://pic1.zhimg.com/a%d.jpg' % i for i in range(4)] + ['https://pic1.zhimg.com/a0.jpg']
tmp = os.path.join(os.path.dirname(os.environ['ZHIHU_TEST_OUT']), 'http-images-%d' % os.getpid())
os.makedirs(tmp, exist_ok=True)
try:
    serial_driver = FakeDriver(0.15)
    t = time.monotonic()
    serial = binding._download_images_http(serial_driver, 'item-a', urls, tmp, '', 1)
    serial_ms = int((time.monotonic() - t) * 1000)

    shutil.rmtree(tmp); os.makedirs(tmp)
    parallel_driver = FakeDriver(0.15)
    t = time.monotonic()
    parallel = binding._download_images_http(parallel_driver, 'item-a', urls, tmp, '', 4)
    parallel_ms = int((time.monotonic() - t) * 1000)

    cross_driver = FakeDriver(0.15)
    cross = binding._download_images_http(cross_driver, 'item-b', urls[:2], tmp, '', 4)
    files = sorted(os.listdir(tmp))
    with open(os.environ['ZHIHU_TEST_OUT'], 'w', encoding='utf-8') as out:
        json.dump({
            'serial': len(serial), 'parallel': len(parallel), 'parallelCalls': len(parallel_driver.calls),
            'cross': len(cross), 'crossCalls': len(cross_driver.calls), 'files': len(files),
            'serialMs': serial_ms, 'parallelMs': parallel_ms,
            'crossRoutes': [item['route'] for item in cross],
        }, out)
finally:
    shutil.rmtree(tmp, ignore_errors=True)
    binding._close()
`);
  const result = JSON.parse(out) as {
    serial: number;
    parallel: number;
    parallelCalls: number;
    cross: number;
    crossCalls: number;
    files: number;
    serialMs: number;
    parallelMs: number;
    crossRoutes: string[];
  };
  assert.equal(result.serial, 4, '同一篇里重复 URL 只下一次，产物仍按 URL 映射到同一文件');
  assert.equal(result.parallel, 4);
  assert.equal(result.parallelCalls, 4, '并发不增加请求数：5 个引用（1 个重复）只发 4 次');
  assert.equal(result.cross, 2, '另一篇引用同一 URL 时仍应产出图片映射');
  assert.equal(result.crossCalls, 0, '跨条目命中缓存，不再发图片请求');
  assert.equal(result.files, 4, '4 个不同 URL 只落 4 个文件，跨条目共享同一份');
  assert.deepEqual(result.crossRoutes, ['cache', 'cache']);
  assert.ok(result.serialMs >= 500, `串行 4×150ms 应至少 500ms，实际 ${result.serialMs}ms`);
  assert.ok(result.parallelMs < result.serialMs * 0.6, `并发应明显快于串行：${result.parallelMs}ms vs ${result.serialMs}ms`);
});
