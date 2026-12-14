/**
 * 包侧：从已登录浏览器导出 Cookie（auth.cookie）。
 *
 * 目的：用户不想 F12 手工粘贴，但 HTTP 模式需要 Cookie 头。
 * 做法是复用已有登录（浏览器已登录），由包从 CDP 上下文读出 cookie。
 *
 * 这个测试锁的是「导出结果能被 HTTP 驱动真的解析」——
 * 而不是「函数返回了一个非空字符串」。取到却格式不对，是最难发现的假成功。
 *
 * 本机沙箱内 spawnSync 调 Python 会 EPERM，故此处 skip；同一组断言另有直接执行验证。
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

test('Cookie 导出：拼出的串能被 HTTP 驱动解析出 z_c0 与 d_c0', { skip: SKIP }, () => {
  const out = runPython(`
import sys
sys.path.insert(0, '.')
import http_driver as hd

cookies = [
    {'name': 'z_c0', 'value': 'abc123', 'domain': '.zhihu.com'},
    {'name': 'd_c0', 'value': 'def456', 'domain': '.zhihu.com'},
    {'name': '_xsrf', 'value': 'xyz', 'domain': '.zhihu.com'},
]
header = hd.cookies_to_header(cookies)
print(header)
print('d_c0=' + hd._extract_d_c0(header))
print('has_z_c0=' + str('z_c0=abc123' in header))
`);
  const [header, extract, hasZ] = out.split('\n');
  assert.equal(header, 'z_c0=abc123; d_c0=def456; _xsrf=xyz');
  assert.equal(extract, 'd_c0=def456');
  assert.equal(hasZ, 'has_z_c0=True');
});

test('Cookie 导出：空列表给出空串，不抛错', { skip: SKIP }, () => {
  const out = runPython(`
import sys
sys.path.insert(0, '.')
import http_driver as hd
print(repr(hd.cookies_to_header([])))
`);
  assert.equal(out, "''");
});

test('Cookie 导出：只取知乎域，别把其他站点的 cookie 混进去', { skip: SKIP }, () => {
  const out = runPython(`
import sys
sys.path.insert(0, '.')
import http_driver as hd
cookies = [
    {'name': 'z_c0', 'value': 'a', 'domain': '.zhihu.com'},
    {'name': 'OTHER', 'value': 'b', 'domain': '.example.com'},
]
print(hd.cookies_to_header(cookies))
`);
  assert.equal(out, 'z_c0=a');
});
