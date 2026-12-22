/**
 * 知乎引擎包：文章所属专栏（column）元数据的归一化与透传。
 *
 * HTTP SSR 与浏览器两条路径都要带上它：宿主靠它把没写专栏名的篇目归回同一专栏。
 * 专栏只是归属线索，不替代正文；缺字段/null 时保持旧行为、不报错。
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
    const probe = spawnSync(candidate, ['-c', 'import sys; assert sys.version_info >= (3, 10)'], { stdio: 'ignore' });
    if (probe.status === 0) return candidate;
    if (probe.error) lastProbeError = probe.error.message;
  }
  return null;
}

const PYTHON = pythonCommand();
const SKIP = PYTHON ? false : `没有可用的 Python${lastProbeError ? `（最后一个错误：${lastProbeError}）` : ''}`;

function runPython(script: string): void {
  const run = spawnSync(PYTHON as string, ['-c', script], {
    cwd: PACK_DIR,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    stdio: 'inherit',
  });
  assert.equal(run.status, 0, `Python 脚本失败（退出码 ${run.status ?? run.error?.message}）`);
}

test('专栏元数据：HTTP SSR / 列表 / 浏览器归一化都只留必要字段，缺失时不影响旧行为', { skip: SKIP }, () => {
  runPython(`
import json, sys
sys.path.insert(0, '.')
sys.path.insert(0, 'vendor')
import http_driver as hd
from zhihu_crawler import ZhihuCrawler

raw_col = {
    'id': 'c_100', 'urlToken': 'c_100', 'title': '《测试专栏》', 'url': 'https://zhuanlan.zhihu.com/c_100',
    'articlesCount': 9, 'intro': '很长的简介不该进入契约', 'author': {'name': '某人', 'avatarUrl': 'x'},
    'created': 1700000000, 'followers': 12,
}
expected = {'id': 'c_100', 'title': '《测试专栏》', 'url': 'https://zhuanlan.zhihu.com/c_100', 'articlesCount': 9}
assert hd._column_to_contract(raw_col) == expected, hd._column_to_contract(raw_col)
assert hd._column_to_contract(None) is None
assert hd._column_to_contract({}) is None
assert hd._column_to_contract({'id': 'c_only'}) == {'id': 'c_only', 'title': ''}
assert hd._column_to_contract({'title': '仅标题', 'articlesCount': 0}) == {'id': '', 'title': '仅标题'}, '0/缺省篇数不写入'
for value in (None, {}, {'id': 'c_only'}, {'title': '仅标题'}, raw_col):
    json.dumps(hd._column_to_contract(value), ensure_ascii=False)

# HTTP 内容页 SSR：文章 detail payload 带 column；回答/无专栏不带。
data = {
    'title': '第一章：启程', 'content': '<p>正文内容足够长。</p>', 'created': 1700000000,
    'voteup_count': 3, 'comment_count': 1, 'author': {'name': '作者', 'url_token': 'writer'},
    'column': raw_col,
}
payload = hd.HttpDriver._detail_payload(None, 'article', '123', 'https://zhuanlan.zhihu.com/p/123', data, 'http-ssr')
assert payload['column'] == expected, payload
assert payload['title'] == '第一章：启程' and payload['authorToken'] == 'writer'
no_col = hd.HttpDriver._detail_payload(None, 'answer', '124', 'https://www.zhihu.com/question/1/answer/124', {
    'title': '问题', 'content': '<p>答案</p>', 'created': 1700000000,
}, 'http-api')
assert 'column' not in no_col

# HTTP 列表 JSON / SSR 实体：若知乎在文章行里带回 column，也沿用同一口径。
row = {'id': '123', 'title': '第一章：启程', 'created': 1700000000, 'voteup_count': 3, 'comment_count': 1, 'column': raw_col}
assert hd.HttpDriver._normalize('article', row)['column'] == expected
assert 'column' not in hd.HttpDriver._normalize('answer', {'id': '124', 'question': {'id': 'q', 'title': '题'}, 'column': raw_col})
state_record = {'id': '123', 'title': '第一章：启程', 'created_time': 1700000000, 'voteup_count': 3, 'comment_count': 1, 'column': raw_col}
assert hd.HttpDriver.normalize_from_state(None, 'article', state_record)['column'] == expected

# 浏览器路径：API 行与 SSR 实体解析同样保留 column，旧版只有标题也不报错。
crawler = ZhihuCrawler(session=object())
assert crawler._normalize('article', {'id': '123', 'title': '第一章：启程', 'created': 1700000000, 'column': raw_col})['column'] == expected
assert 'column' not in crawler._normalize('article', {'id': '123', 'title': '没有专栏字段', 'created': 1700000000})

class FakePage:
    pass

class FakeSession:
    def __init__(self, entity):
        self.entity = entity
    def ssr_entities(self, page):
        return {'ok': True, 'entities': {'articles': {'123': self.entity}}}

entity = {'title': '第一章：启程', 'content': '<p>正文</p>', 'created_time': 1700000000,
          'voteup_count': 2, 'comment_count': 1, 'column': raw_col}
merged = ZhihuCrawler(FakeSession(entity))._from_ssr(FakePage(), {
    'id': '123', 'type': 'article', 'title': '', 'created_at': 0, 'voteup': 0, 'comment_count': 0,
})
assert merged['column'] == expected, merged
merged_old = ZhihuCrawler(FakeSession({'title': '老文章', 'content': '<p>正文</p>', 'created_time': 1700000000}))._from_ssr(
    FakePage(), {'id': '123', 'type': 'article', 'title': '老文章', 'created_at': 0, 'voteup': 0, 'comment_count': 0})
assert 'column' not in merged_old
print('ok')
`);
});

test('引擎适配器：浏览器详情与列表契约透传 column，旧条目不凭空多字段', { skip: SKIP }, () => {
  runPython(`
import sys
sys.path.insert(0, '.')
sys.path.insert(0, 'vendor')
import adapter as adapter_module

class Sink:
    def __init__(self): self.items = []; self.logs = []
    def item(self, item): self.items.append(item)
    def log(self, msg, level='info', scope=None, **k): self.logs.append((level, msg))
    def progress(self, *a, **k): pass
    def stats(self, **k): pass

raw_col = {'id': 'c_100', 'title': '《测试专栏》', 'url': 'https://zhuanlan.zhihu.com/c_100', 'articlesCount': 9, 'intro': '忽略'}
expected = {'id': 'c_100', 'title': '《测试专栏》', 'url': 'https://zhuanlan.zhihu.com/c_100', 'articlesCount': 9}
assert adapter_module.column_to_contract(raw_col) == expected
assert adapter_module.column_to_contract(None) is None and adapter_module.column_to_contract({}) is None
ref = adapter_module.ref_to_contract({'id': '123', 'type': 'article', 'url': 'https://zhuanlan.zhihu.com/p/123',
                                      'title': '第一章', 'column': raw_col})
assert ref['column'] == expected, ref
ref_old = adapter_module.ref_to_contract({'id': '124', 'type': 'answer', 'title': '题'})
assert 'column' not in ref_old

class FakeSession:
    def is_alive(self): return True

class FakeCrawler:
    def fetch_detail(self, item):
        return {
            'title': '第一章：启程', 'question': '', 'author': '原作者', 'author_token': 'original-writer',
            'created_at': 1700000000000, 'updated_at': 0, 'voteup': 5, 'comment_count': 2,
            'content_html': '<p>正文内容足够长。</p>', 'column': raw_col,
        }, 'ssr'

sink = Sink()
binding = adapter_module.Adapter(sink)
binding.session = FakeSession()
binding.crawler = FakeCrawler()
result = binding.item_detail({
    'kind': 'article', 'id': '123', 'url': 'https://zhuanlan.zhihu.com/p/123', 'title': '旧标题',
    'imageMode': 'none', 'driver': 'browser',
})
item = result['item']
assert item['title'] == '第一章：启程' and item['author'] == '原作者' and item['authorToken'] == 'original-writer'
assert item['column'] == expected, item
assert item['bodyMd'].strip()

class OldCrawler(FakeCrawler):
    def fetch_detail(self, item):
        filled, route = super().fetch_detail(item)
        filled.pop('column', None)
        return filled, route
binding.crawler = OldCrawler()
old = binding.item_detail({'kind': 'article', 'id': '124', 'url': 'https://zhuanlan.zhihu.com/p/124',
                           'title': '旧版', 'imageMode': 'none', 'driver': 'browser'})['item']
assert 'column' not in old, old
print('ok')
`);
});
