/**
 * 知乎引擎包：赞同活动流的归一化（纯函数，不联网）。
 *
 * 夹具按 2026-12-22 真实接口观察到的形状手工构造，只保留与抓取有关的字段：
 * 回答/文章的正文时间字段不同（created_time vs created），URL 与问题标题来源也不同。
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
    // 继承 / 忽略 stdio，不经过管道：受限环境（含本机沙箱）会拒绝管道子进程。
    const probe = spawnSync(candidate, ['-c', 'import sys; assert sys.version_info >= (3, 10)'], { stdio: 'ignore' });
    if (probe.status === 0) return candidate;
    if (probe.error) lastProbeError = probe.error.message;
  }
  return null;
}

const PYTHON = pythonCommand();
const SKIP = PYTHON ? false : `没有可用的 Python${lastProbeError ? `（最后一个错误：${lastProbeError}）` : ''}`;

function runPython(script: string): string {
  const run = spawnSync(PYTHON as string, ['-c', script], {
    cwd: PACK_DIR,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    stdio: 'inherit',
  });
  assert.equal(run.status, 0, `Python 脚本失败（退出码 ${run.status ?? run.error?.message}）`);
  return '';
}

test('赞同活动：只把赞同回答/文章归一化成条目，保留原作者与原文元数据', { skip: SKIP }, () => {
  runPython(`
import sys
sys.path.insert(0, 'vendor')
from liked import normalize_liked_activity

answer_raw = {
    'id': 'a-action-1', 'type': 'feed', 'verb': 'MEMBER_VOTEUP_ANSWER', 'created_time': 1797902821,
    'target': {
        'id': '2107968365843293736', 'type': 'answer', 'url': 'https://api.zhihu.com/answers/2107968365843293736',
        'voteup_count': 7, 'comment_count': 3, 'created_time': 1795358822, 'updated_time': 1795408723,
        'question': {'id': '2043732533175743962', 'title': ' 原始问题？ ', 'type': 'question'},
        'author': {'id': 'c173', 'name': ' 陈工 ', 'url_token': 'chen-gong', 'type': 'people'},
    },
}
answer = normalize_liked_activity(answer_raw)
assert answer is not None, '赞同回答应被接受'
assert answer['id'] == '2107968365843293736', answer
assert answer['type'] == 'answer', answer
assert answer['title'] == '原始问题？', answer
assert answer['question'] == '原始问题？', answer
assert answer['question_id'] == '2043732533175743962', answer
assert answer['url'] == 'https://www.zhihu.com/question/2043732533175743962/answer/2107968365843293736', answer
assert answer['created_at'] == 1795358822000, answer
assert answer['updated_at'] == 1795408723000, answer
assert answer['voteup'] == 7 and answer['comment_count'] == 3, answer
assert answer['author'] == '陈工', answer
assert answer['author_token'] == 'chen-gong', answer

article_raw = {
    'id': 'a-action-2', 'type': 'feed', 'verb': 'MEMBER_VOTEUP_ARTICLE', 'created_time': 1797863344,
    'target': {
        'id': '2118443773042614826', 'type': 'article',
        'url': 'https://zhuanlan.zhihu.com/p/2118443773042614826',
        'title': ' 一篇文章 ', 'created': 1797856505, 'updated': 1797859999,
        'voteup_count': 17, 'comment_count': 22, 'excerpt': '摘要不参与列表',
        'author': {'name': '林溪', 'url_token': 'lin-xi', 'type': 'people'},
    },
}
article = normalize_liked_activity(article_raw)
assert article is not None, '赞同文章应被接受'
assert article['id'] == '2118443773042614826', article
assert article['type'] == 'article', article
assert article['title'] == '一篇文章', article
assert article['question'] == '' and article['question_id'] == '', article
assert article['url'] == 'https://zhuanlan.zhihu.com/p/2118443773042614826', article
assert article['created_at'] == 1797856505000, article
assert article['updated_at'] == 1797859999000, article
assert article['voteup'] == 17 and article['comment_count'] == 22, article
assert article['author'] == '林溪' and article['author_token'] == 'lin-xi', article

# 非「赞同回答/文章」的动作一律不进合集（即使 target 恰好是回答/文章）
for raw in [
    {'verb': 'MEMBER_CREATE_ANSWER', 'target': answer_raw['target']},
    {'verb': 'MEMBER_VOTE_PIN', 'target': {'id': '9', 'type': 'pin', 'like_count': 3}},
    {'verb': 'MEMBER_FOLLOW_QUESTION', 'target': {'id': '3', 'type': 'question', 'title': '问题'}},
    {'type': 'feed', 'target': {'id': '5', 'type': 'answer', 'question': {'id': 'q', 'title': '推荐'}}},
    {'verb': 'MEMBER_VOTEUP_ANSWER', 'target': {'id': '6', 'type': 'answer'}},
    {'verb': 'MEMBER_VOTEUP_ANSWER', 'target': {'id': '7', 'type': 'pin'}},
    {'verb': 'MEMBER_VOTEUP_ANSWER'},
    None, {},
]:
    assert normalize_liked_activity(raw) is None, '不应接受：%r' % (raw,)
print('ok')
`);
});

test('浏览器赞同列表：同一活动流归一化、跟随 paging.next、过滤其他动作、按内容 id 去重', { skip: SKIP }, () => {
  runPython(`
import sys
sys.path.insert(0, 'vendor')
from zhihu_crawler import ZhihuCrawler

class FakeSession:
    def __init__(self, responses):
        self.responses = responses
        self.paths = []
    def api(self, path, retries=None, allow_status=()):
        self.paths.append(path)
        return self.responses[path]

FIRST = '/api/v3/moments/tester/activities?limit=10&offset=0&desktop=true&ws_qiangzhisafe=0'
NEXT = 'http://www.zhihu.com/api/v3/moments/tester/activities?offset=111&page_num=1'
NEXT_HTTPS = NEXT.replace('http://', 'https://')

ans = lambda aid, tid: {'id': aid, 'type': 'feed', 'verb': 'MEMBER_VOTEUP_ANSWER', 'target': {
    'id': tid, 'type': 'answer', 'created_time': 1700000000, 'updated_time': 0, 'voteup_count': 7,
    'comment_count': 2, 'question': {'id': 'q1', 'title': '问题一'}, 'author': {'name': '陈工', 'url_token': 'chen-gong'}}}
art = lambda aid, tid: {'id': aid, 'type': 'feed', 'verb': 'MEMBER_VOTEUP_ARTICLE', 'target': {
    'id': tid, 'type': 'article', 'title': '文章一', 'created': 1700000100, 'updated': 0, 'voteup_count': 17,
    'comment_count': 4, 'author': {'name': '林溪', 'url_token': 'lin-xi'}}}
other = {'id': 'x', 'type': 'feed', 'verb': 'MEMBER_FOLLOW_QUESTION', 'target': {'id': '3', 'type': 'question'}}

responses = {
    FIRST: {'data': [other, ans('a1', '101'), art('a2', '201')], 'paging': {'is_end': False, 'next': NEXT}},
    NEXT_HTTPS: {'data': [ans('a1-repeat', '101'), ans('a3', '102'), other], 'paging': {'is_end': True, 'next': ''}},
}
session = FakeSession(responses)
crawler = ZhihuCrawler(session=session)
got = list(crawler.iter_liked({'token': 'tester'}))
assert session.paths == [FIRST, NEXT_HTTPS], session.paths
assert [x['id'] for x in got] == ['101', '201', '102'], got
assert [x['type'] for x in got] == ['answer', 'article', 'answer'], got
assert got[0]['title'] == '问题一' and got[0]['question'] == '问题一' and got[0]['question_id'] == 'q1', got[0]
assert got[0]['url'] == 'https://www.zhihu.com/question/q1/answer/101', got[0]
assert got[0]['author'] == '陈工' and got[0]['author_token'] == 'chen-gong', got[0]
assert got[0]['voteup'] == 7 and got[0]['comment_count'] == 2 and got[0]['created_at'] == 1700000000000, got[0]
assert got[1]['url'] == 'https://zhuanlan.zhihu.com/p/201' and got[1]['author'] == '林溪', got[1]
assert got[1]['created_at'] == 1700000100000, got[1]

# max_pages 生效：只取第一页
session2 = FakeSession(responses)
only_first = list(ZhihuCrawler(session=session2).iter_liked({'token': 'tester'}, max_pages=1))
assert [x['id'] for x in only_first] == ['101', '201'], only_first
assert session2.paths == [FIRST], session2.paths
print('ok')
`);
});

test('引擎适配器：kind=liked 在浏览器驱动走 iter_liked，事件保留原作者且增量只吐新条目', { skip: SKIP }, () => {
  runPython(`
import sys
sys.path.insert(0, '.')
sys.path.insert(0, 'vendor')
import adapter as adapter_module

class Sink:
    def __init__(self): self.items = []; self.logs = []; self.progresses = []
    def item(self, item): self.items.append(item)
    def log(self, msg, level='info', scope=None, **k): self.logs.append((level, msg))
    def progress(self, *a, **k): self.progresses.append(a)

class FakeSession:
    def is_alive(self): return True

class FakeCrawler:
    def iter_items(self, *a, **k):
        raise AssertionError('赞同来源不能改走作者原创 iter_items')
    def iter_liked(self, profile, max_pages=None):
        assert profile['token'] == 'tester'
        assert max_pages == 3
        yield {'id': '101', 'type': 'answer', 'url': 'https://www.zhihu.com/question/q1/answer/101',
               'title': '问题一', 'question': '问题一', 'created_at': 1700000000000, 'voteup': 7,
               'comment_count': 2, 'author': '陈工', 'author_token': 'chen-gong'}
        yield {'id': '201', 'type': 'article', 'url': 'https://zhuanlan.zhihu.com/p/201',
               'title': '文章一', 'question': '', 'created_at': 1700000100000, 'voteup': 17,
               'comment_count': 4, 'author': '林溪', 'author_token': 'lin-xi'}

def make(sink):
    binding = adapter_module.Adapter(sink)
    binding.session = FakeSession()
    binding.crawler = FakeCrawler()
    binding._profile = lambda target: {'token': 'tester', 'screen_name': '整理者', 'answers_count': 0, 'articles_count': 0}
    return binding

sink = Sink(); binding = make(sink)
result = binding.source_list({'target': 'tester', 'kind': 'liked', 'driver': 'browser', 'maxPages': 3})
assert result == {'count': 2, 'totals': 2, 'mode': 'browser'}, result
assert [x['id'] for x in sink.items] == ['101', '201'], sink.items
assert sink.items == [
    {'id': '101', 'kind': 'answer', 'url': 'https://www.zhihu.com/question/q1/answer/101', 'title': '问题一',
     'createdAt': 1700000000000, 'voteup': 7, 'commentCount': 2, 'question': '问题一', 'author': '陈工', 'authorToken': 'chen-gong'},
    {'id': '201', 'kind': 'article', 'url': 'https://zhuanlan.zhihu.com/p/201', 'title': '文章一',
     'createdAt': 1700000100000, 'voteup': 17, 'commentCount': 4, 'question': '', 'author': '林溪', 'authorToken': 'lin-xi'},
], sink.items
assert any('取到 2 条、其中新增 2 条（浏览器模式）' in msg for _, msg in sink.logs), sink.logs

# 增量：第一条已知、不再发给宿主；第二条仍发；返回新增计数 1
inc_sink = Sink(); inc = make(inc_sink)
res = inc.source_list({'target': 'tester', 'kind': 'liked', 'driver': 'browser', 'maxPages': 3,
                       'knownIds': ['101'], 'stopOnKnownPage': True})
assert res['count'] == 1 and res['totals'] == 2 and res['mode'] == 'browser', res
assert [x['id'] for x in inc_sink.items] == ['201'], inc_sink.items
print('ok')
`);
});

test('浏览器接口响应：超长整数 id 在 Python 侧解析，页面 JS 的 JSON.parse 不丢精度', { skip: SKIP }, () => {
  runPython(`
import json, sys
sys.path.insert(0, 'vendor')
from session import ZhihuSession
from zhihu_crawler import ZhihuCrawler

EXACT = '2118467389188843061'
raw = json.dumps({'data': [{'id': 'act-1', 'type': 'feed', 'verb': 'MEMBER_VOTEUP_ANSWER', 'target': {
    'id': 2118467389188843061, 'type': 'answer', 'created_time': 1797861984, 'voteup_count': 13,
    'comment_count': 3, 'question': {'id': 2038595459820822572, 'title': '问题'},
    'author': {'name': '原作者', 'url_token': 'author-token'},
}}], 'paging': {'is_end': True, 'next': ''}}, ensure_ascii=False)

class FakePage:
    """模拟页面内 JSON.parse 的结果：超出 2^53-1 的整数被 JS 舍入。"""
    def evaluate(self, script, arg=None):
        return {
            'status': 200, 'contentType': 'application/json', 'length': len(raw),
            'data': json.loads(raw.replace(EXACT, '2118467389188843000')),  # 旧 JS 返回的已舍入值
            'text': raw,
        }

class Probe(ZhihuSession):
    def __init__(self):
        self._page = FakePage()
        self.pacer = None
        self.warm_url = None
    def _sleep(self, attempt=0): pass
    def is_alive(self): return True
    def _ensure_ready(self): pass

plain = Probe().api('/api/v3/moments/tester/activities')
assert plain['data'][0]['target']['id'] == int(EXACT), plain
got = list(ZhihuCrawler(session=Probe()).iter_liked({'token': 'tester'}))
assert [x['id'] for x in got] == [EXACT], got
assert got[0]['url'] == 'https://www.zhihu.com/question/2038595459820822572/answer/' + EXACT, got[0]
print('ok')
`);
});

test('HTTP 赞同列表：混合归一化、跟随下一页、去重、记录跳过数量、增量整页旧内容即停', { skip: SKIP }, () => {
  runPython(`
import sys
sys.path.insert(0, '.')
sys.path.insert(0, 'vendor')
import http_driver as hd
from liked import normalize_liked_activity

class Sink:
    def __init__(self):
        self.logs = []
        self.items = []
    def log(self, msg, level='info', **k): self.logs.append((level, msg))
    def progress(self, *a, **k): pass
    def stats(self, **k): pass
    def item(self, item): self.items.append(item)

def answer(action_id, target_id):
    return {'id': action_id, 'type': 'feed', 'verb': 'MEMBER_VOTEUP_ANSWER', 'target': {
        'id': target_id, 'type': 'answer', 'created_time': 1700000000, 'voteup_count': 10,
        'comment_count': 2, 'question': {'id': 'q1', 'title': '问题一'},
        'author': {'name': '陈工', 'url_token': 'chen-gong'}}}

def article(action_id, target_id):
    return {'id': action_id, 'type': 'feed', 'verb': 'MEMBER_VOTEUP_ARTICLE', 'target': {
        'id': target_id, 'type': 'article', 'title': '文章一', 'created': 1700000100,
        'voteup_count': 20, 'comment_count': 3,
        'author': {'name': '林溪', 'url_token': 'lin-xi'}}}

follow = {'id': 'f1', 'type': 'feed', 'target': {'id': '9', 'type': 'question', 'title': '关注的问题'}}
vote_pin = {'id': 'p1', 'type': 'feed', 'verb': 'MEMBER_VOTE_PIN', 'target': {'id': '8', 'type': 'pin'}}

FIRST = 'https://www.zhihu.com/api/v3/moments/tester/activities?limit=10&offset=0&desktop=true&ws_qiangzhisafe=0'
NEXT_HTTP = 'http://www.zhihu.com/api/v3/moments/tester/activities?offset=111&page_num=1'
NEXT_HTTPS = NEXT_HTTP.replace('http://', 'https://')

# 1) 全量：混合两页；第二页重复一条；非赞同动作不计入
pages = {
    FIRST: {'data': [follow, answer('a1', '101'), vote_pin, article('a2', '201')],
            'paging': {'is_end': False, 'next': NEXT_HTTP}},
    NEXT_HTTPS: {'data': [answer('a1-again', '101'), answer('a3', '102'), follow],
                 'paging': {'is_end': True, 'next': ''}},
}
class Probe(hd.HttpDriver):
    def __init__(self, pages):
        super().__init__(Sink(), cookie='z_c0=x', delay=0, jitter=0)
        self.pages = pages
        self.urls = []
    def _get_json(self, url, retries=None, kind=""):
        self.urls.append(url)
        return self.pages[url]

sink = Sink()
probe = Probe(pages); probe.sink = sink
got = probe.liked_items('tester', on_item=sink.item)
assert probe.urls == [FIRST, NEXT_HTTPS], probe.urls
assert [x['id'] for x in got] == ['101', '201', '102'], got
assert [x['kind'] for x in got] == ['answer', 'article', 'answer'], got
assert got[0] == {'id': '101', 'kind': 'answer', 'url': 'https://www.zhihu.com/question/q1/answer/101',
                   'title': '问题一', 'question': '问题一', 'createdAt': 1700000000000,
                   'voteup': 10, 'commentCount': 2, 'author': '陈工', 'authorToken': 'chen-gong'}, got[0]
assert got[1]['url'] == 'https://zhuanlan.zhihu.com/p/201' and got[1]['title'] == '文章一', got[1]
assert got[1]['author'] == '林溪' and got[1]['authorToken'] == 'lin-xi', got[1]
assert [x['id'] for x in sink.items] == ['101', '201', '102'], 'on_item 必须实时收到每条'
joined = '\\n'.join(msg for _, msg in sink.logs)
assert '跳过其他动态' in joined, joined
assert '赞同列表完成：共 3 条（赞同回答 2 / 赞同文章 1；跳过其他动态 3 条）' in joined, joined

# 2) 增量：已知 102；第一页 101 新 + 102 旧 -> 继续；第二页只有旧 + 其他动态 -> 停，不抓第三页
THIRD = 'https://www.zhihu.com/api/v3/moments/tester/activities?offset=222&page_num=1'
inc_pages = {
    NEXT_HTTPS: {'data': [answer('n1', '101'), answer('o1', '102')],
                 'paging': {'is_end': False, 'next': 'https://www.zhihu.com/api/v3/moments/tester/activities?offset=111&page_num=1'}},
}
# 用两个不同的 offset 构造成第一页/第二页，第三页放新内容验证不会被请求
P1 = NEXT_HTTPS
P2 = 'https://www.zhihu.com/api/v3/moments/tester/activities?offset=112&page_num=2'
P3 = 'https://www.zhihu.com/api/v3/moments/tester/activities?offset=113&page_num=3'
inc_pages = {
    FIRST: {'data': [follow, answer('n1', '101'), answer('o1', '102')], 'paging': {'is_end': False, 'next': P2}},
    P2: {'data': [follow, answer('o2', '102'), vote_pin], 'paging': {'is_end': False, 'next': P3}},
    P3: {'data': [answer('n9', '999')], 'paging': {'is_end': True, 'next': ''}},
}
inc_sink = Sink(); inc = Probe(inc_pages); inc.sink = inc_sink
inc_got = inc.liked_items('tester', seen={'102'}, on_item=inc_sink.item)
assert [x['id'] for x in inc_got] == ['101'], inc_got
assert inc.urls == [FIRST, P2], inc.urls
assert any('已到已归档内容' in msg or '停止' in msg for _, msg in inc_sink.logs), inc_sink.logs

# 3) 签名/登录错误必须上抛给适配器回落，不能吞成空清单
class Fatal(hd.HttpDriver):
    def _get_json(self, url, retries=None, kind=""): raise hd.SignatureRequired('HTTP 403：需要签名或登录')
f = Fatal(Sink(), cookie='z_c0=x')
try:
    f.liked_items('tester')
    raise AssertionError('应当上抛 SignatureRequired')
except hd.SignatureRequired:
    pass
print('ok')
`);
});
