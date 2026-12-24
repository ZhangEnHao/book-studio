/**
 * 雪球引擎包：作者资料必须属于链接指向的 UID，不能拿当前登录账号充数。
 *
 * 真实故障：登录态下 `/user/show.json?user_id=<目标>` 会忽略参数，返回当前登录用户；
 * 旧实现直接采用，导致 1720252828（自在谷）被识别成登录账号「停手豪」。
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

const TARGET_UID = '1720252828';
const TARGET = {
  id: 1720252828,
  screen_name: '自在谷',
  description: '投资/经营/财富管理之践行者',
  followers_count: 17854,
  status_count: 11400,
  profile_image_url:
    'community/20231/1675378992378-1675378992651.jpeg,community/20231/1675378992378-1675378992651.jpeg!180x180.png',
};
const LOGGED_IN = {
  id: 4494864719,
  screen_name: '停手豪',
  description: null,
  followers_count: 2,
  status_count: 3,
  profile_image_url: 'community/20240/1704965159401-1704965163344.png,community/20240/1704965159401-1704965163344.png!180x180.png',
};

test('雪球引擎：资料接口按目标 id 查询；登录账号混进来时拒绝并回退到目标作者的动态列表', { skip: SKIP }, async () => {
  const raw = runPython(`
import json, sys
sys.path.insert(0, ".")
sys.path.insert(0, "vendor")
import book_crawler
print(json.dumps(book_crawler._PROFILE_JS))
`);
  const profileJs = JSON.parse(raw) as string;
  const profileFn = new Function(`return (${profileJs});`)() as (args: { uid: string }) => Promise<Record<string, unknown>>;
  const realFetch = globalThis.fetch;

  async function run(handler: (url: string) => unknown): Promise<{ result: Record<string, unknown>; calls: string[] }> {
    const calls: string[] = [];
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      const data = handler(url);
      return {
        headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? 'application/json' : null) },
        json: async () => data,
      };
    }) as unknown as typeof fetch;
    const result = await profileFn({ uid: TARGET_UID });
    return { result, calls };
  }

  try {
    // 1) 正确写法：?id=<目标> 返回目标本人，直接采用，不应再打动态列表。
    const ok = await run((url) => {
      if (url.startsWith('/user/show.json')) {
        return url === `/user/show.json?id=${TARGET_UID}` ? TARGET : LOGGED_IN;
      }
      if (url.startsWith('/v4/statuses/user_timeline.json')) return { statuses: [{ user: TARGET }] };
      throw new Error(`unexpected url ${url}`);
    });
    assert.deepEqual(ok.calls, [`/user/show.json?id=${TARGET_UID}`], '资料查询必须用 id=目标 UID');
    assert.equal(ok.result['id'], TARGET_UID);
    assert.equal(ok.result['screen_name'], '自在谷');
    assert.equal(ok.result['followers'], 17854);
    assert.equal(ok.result['status_count'], 11400);
    assert.equal(ok.result['source'], 'show');

    // 2) 资料接口即使回了登录账号「停手豪」，id 不匹配必须丢弃，改用目标作者动态里的 user。
    const fallback = await run((url) => {
      if (url.startsWith('/user/show.json')) return LOGGED_IN;
      if (url.startsWith('/v4/statuses/user_timeline.json')) return { statuses: [{ user: LOGGED_IN }, { user: TARGET }] };
      throw new Error(`unexpected url ${url}`);
    });
    assert.equal(fallback.calls[0], `/user/show.json?id=${TARGET_UID}`);
    assert.match(fallback.calls[1] ?? '', /^\/v4\/statuses\/user_timeline\.json\?user_id=1720252828/);
    assert.equal(fallback.result['id'], TARGET_UID);
    assert.equal(fallback.result['screen_name'], '自在谷');
    assert.equal(fallback.result['description'], '投资/经营/财富管理之践行者');
    assert.equal(fallback.result['followers'], 17854);
    assert.equal(fallback.result['status_count'], 11400);
    assert.equal(fallback.result['source'], 'timeline');

    // 3) 所有来源都只拿到别的账号：宁可不返回资料，也不能冒充目标作者。
    const mismatch = await run((url) => {
      if (url.startsWith('/user/show.json')) return LOGGED_IN;
      if (url.startsWith('/v4/statuses/user_timeline.json')) return { statuses: [{ user: LOGGED_IN }] };
      throw new Error(`unexpected url ${url}`);
    });
    assert.equal(mismatch.result['id'], '');
    assert.equal(mismatch.result['screen_name'], '');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('雪球引擎：get_profile 只接受目标 UID 的资料，并把头像规整成可下载的原图地址', { skip: SKIP }, () => {
  const out = runPython(`
import json, sys
sys.path.insert(0, ".")
sys.path.insert(0, "vendor")
import book_crawler

class FakePage:
    def __init__(self, payload):
        self.payload = payload
    def is_closed(self):
        return False
    def evaluate(self, script, args):
        return self.payload

crawler = book_crawler.BookCrawler.__new__(book_crawler.BookCrawler)
crawler._page = FakePage({
    "id": "1720252828", "screen_name": "自在谷", "description": "投资/经营/财富管理之践行者",
    "followers": 17854, "status_count": 11400,
    "avatar": "community/20231/1675378992378-1675378992651.jpeg,community/20231/1675378992378-1675378992651.jpeg!180x180.png",
    "source": "show",
})
good = crawler.get_profile("1720252828")
crawler._page = FakePage({
    "id": "4494864719", "screen_name": "停手豪", "description": None,
    "followers": 2, "status_count": 3,
    "avatar": "community/20240/1704965159401-1704965163344.png",
    "source": "show",
})
bad = crawler.get_profile("1720252828")
print(json.dumps({"good": good, "bad": bad}, ensure_ascii=False))
`);
  const { good, bad } = JSON.parse(out) as {
    good: Record<string, unknown>;
    bad: Record<string, unknown>;
  };
  assert.equal(good['user_id'], TARGET_UID);
  assert.equal(good['screen_name'], '自在谷');
  assert.equal(good['description'], '投资/经营/财富管理之践行者');
  assert.equal(good['followers_count'], 17854);
  assert.equal(good['status_count'], 11400);
  assert.equal(
    good['avatar_url'],
    'https://xavatar.imedao.com/community/20231/1675378992378-1675378992651.jpeg',
  );
  assert.equal(good['profile_url'], 'https://xueqiu.com/u/1720252828');
  assert.equal(bad['user_id'], TARGET_UID, '对外仍报告目标 UID');
  assert.equal(bad['screen_name'], TARGET_UID, '资料不属于目标时退回 UID，不能显示登录账号昵称');
  assert.equal(bad['avatar_url'], '');
  assert.equal(bad['followers_count'], 0);
  assert.equal(bad['status_count'], 0);
});
