/**
 * 雪球引擎包：浏览器被关掉后，缓存里的旧连接不能拖垮登录自检与链接识别。
 *
 * 真实故障：引擎进程复用后仍持有已断开的 Playwright 连接，contexts 为空，
 * profile.resolve / auth.status 直接抛 IndexError: list index out of range。
 * 这里用真实 adapter.py + 假浏览器对象复现，不启动 Chrome。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(here, '..', '..');
const PACK_DIR = path.join(PROJECT_ROOT, 'packs', 'xueqiu-spyder');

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

test('雪球引擎：缓存的浏览器连接断开、无上下文或上下文已关闭时，识别与登录自检会重连而不是 IndexError', { skip: SKIP }, () => {
  const out = runPython(`
import json, sys
sys.path.insert(0, ".")
import adapter

class FakeBrowser:
    def __init__(self, connected, contexts):
        self._connected = connected
        self.contexts = contexts
    def is_connected(self):
        return self._connected

class FakeContext:
    def cookies(self, urls=None):
        return [{"name": "xq_a_token", "value": "probe-token"}]

class ClosedContext:
    def cookies(self, urls=None):
        raise RuntimeError("Target page, context or browser has been closed")

class StaleCrawler:
    def __init__(self, browser):
        self._browser = browser
        self.closed = False
    def resolve_target(self, raw):
        raise IndexError("list index out of range")
    def get_profile(self, user_id):
        raise IndexError("list index out of range")
    def close(self):
        self.closed = True

class FreshCrawler:
    def __init__(self):
        self._browser = FakeBrowser(True, [FakeContext()])
        self.calls = []
        self.closed = False
    def resolve_target(self, raw):
        self.calls.append(["resolve", raw])
        return "1720252828", ""
    def get_profile(self, user_id):
        self.calls.append(["profile", user_id])
        return {
            "user_id": user_id,
            "screen_name": "治雨",
            "description": "",
            "followers_count": 1,
            "status_count": 2,
            "avatar_url": "",
            "profile_url": "https://xueqiu.com/u/" + user_id,
        }
    def close(self):
        self.closed = True

created = []
def fake_book_crawler():
    crawler = FreshCrawler()
    created.append(crawler)
    return crawler

adapter.BookCrawler = fake_book_crawler
target = "https://www.xueqiu.com/u/1720252828"
report = []
for label, browser in [
    ("disconnected", FakeBrowser(False, [])),
    ("no-context", FakeBrowser(True, [])),
    ("closed-context", FakeBrowser(True, [ClosedContext()])),
]:
    created.clear()
    engine = adapter.Adapter()
    stale = StaleCrawler(browser)
    engine.crawler = stale
    profile = engine.profile_resolve({"target": target})["profile"]
    status = engine.auth_status({})
    engine.profile_resolve({"target": target})
    report.append({
        "case": label,
        "closed": stale.closed,
        "created": len(created),
        "token": profile["token"],
        "screenName": profile["screenName"],
        "loggedIn": status["loggedIn"],
        "calls": created[0].calls if created else [],
        "freshClosed": created[0].closed if created else None,
    })
print(json.dumps(report, ensure_ascii=False))
`);
  const report = JSON.parse(out) as Array<{
    case: string;
    closed: boolean;
    created: number;
    token: string;
    screenName: string;
    loggedIn: boolean;
    calls: Array<[string, string]>;
    freshClosed: boolean | null;
  }>;
  assert.deepEqual(report.map((entry) => entry.case), ['disconnected', 'no-context', 'closed-context']);
  for (const entry of report) {
    assert.equal(entry.closed, true, `${entry.case}: 旧连接应被关闭`);
    assert.equal(entry.created, 1, `${entry.case}: 应只重连一次，随后复用新连接`);
    assert.equal(entry.freshClosed, false, `${entry.case}: 还活着的新连接不应被关掉`);
    assert.equal(entry.token, '1720252828');
    assert.equal(entry.screenName, '治雨');
    assert.equal(entry.loggedIn, true);
    assert.equal(entry.calls.filter(([kind]) => kind === 'profile').length, 1, '作者资料只取一次');
  }
});
