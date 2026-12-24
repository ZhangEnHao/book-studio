"""雪球正文获取路由测试（公开接口 Adapter.source_list / item.detail，注入假浏览器）。

不连网、不启动 Chrome：验证正文优先来自列表缓存、截断时走详情 JSON 接口、
最后才单次要 DOM，避免每篇 25s×2 导航超时。
"""
import os
import sys
import unittest

PACK_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACK_DIR not in sys.path:
    sys.path.insert(0, PACK_DIR)

import adapter as adapter_module
from crawler import CrawlerError


class FakeSink:
    def __init__(self):
        self.items = []
        self.stat_events = []

    def item(self, ref):
        self.items.append(ref)

    def stats(self, **kwargs):
        self.stat_events.append(kwargs)

    def log(self, msg, **kwargs):
        pass

    def progress(self, *args, **kwargs):
        pass


class FakeCrawler:
    def __init__(self, timelines=None, status_detail=None, dom_detail=None):
        self.timelines = timelines or []
        self.status_detail = status_detail
        self.dom_detail = dom_detail
        self.calls = []

    def iter_timeline(self, uid, **kwargs):
        self.calls.append(('iter_timeline', uid))
        for page, statuses in self.timelines:
            yield page, statuses

    def fetch_status_detail(self, status_id):
        self.calls.append(('fetch_status_detail', status_id))
        return self.status_detail

    def fetch_detail(self, url):
        self.calls.append(('fetch_detail', url))
        return self.dom_detail


class AdapterDetailRoutingTest(unittest.TestCase):
    def make_adapter(self, crawler):
        return adapter_module.Adapter(sink=FakeSink(), crawler=crawler)

    def test_cached_full_description_needs_no_browser_call(self):
        crawler = FakeCrawler()
        binding = self.make_adapter(crawler)
        binding.status_cache['1001'] = {
            'id': 1001,
            'description': '<p>这是列表里已经给全的正文内容。</p>',
            'text': '',
        }
        result = binding.item_detail({
            'id': '1001',
            'url': 'https://xueqiu.com/statuses/1001',
            'imageMode': 'none',
        })
        self.assertIn('列表里已经给全的正文内容', result['item']['bodyMd'])
        self.assertEqual(result['item']['detailRoute'], 'list')
        self.assertEqual(crawler.calls, [], '正文已在列表缓存里时不应再碰浏览器')

    def test_truncated_description_uses_status_api_not_dom(self):
        crawler = FakeCrawler(status_detail={
            'ok': True,
            'title': '截断文章',
            'html': '<p>详情接口补全的正文</p>',
        })
        binding = self.make_adapter(crawler)
        binding.status_cache['1002'] = {
            'id': 1002,
            'title': '截断文章',
            'description': '<p>列表只给一段摘要...</p>',
            'text': '',
        }
        result = binding.item_detail({
            'id': '1002',
            'url': 'https://xueqiu.com/1720252828/1002',
            'title': '截断文章',
            'imageMode': 'none',
        })
        self.assertIn('详情接口补全的正文', result['item']['bodyMd'])
        self.assertEqual(result['item']['detailRoute'], 'api')
        self.assertEqual(crawler.calls, [('fetch_status_detail', '1002')])

    def test_api_failure_falls_back_to_dom_once(self):
        crawler = FakeCrawler(status_detail=None, dom_detail={
            'ok': True,
            'title': '兜底标题',
            'html': '<p>DOM 兜底正文</p>',
        })
        binding = self.make_adapter(crawler)
        result = binding.item_detail({
            'id': '1003',
            'url': 'https://xueqiu.com/1720252828/1003',
            'title': '兜底标题',
            'imageMode': 'none',
        })
        self.assertIn('DOM 兜底正文', result['item']['bodyMd'])
        self.assertEqual(result['item']['detailRoute'], 'dom')
        self.assertEqual([call[0] for call in crawler.calls], ['fetch_status_detail', 'fetch_detail'])

    def test_column_article_always_fetches_detail_even_when_description_has_no_ellipsis(self):
        """专栏长文列表只给摘要/问答片段，即使不以 ... 结尾也必须补详情。"""
        crawler = FakeCrawler(status_detail={
            'ok': True,
            'title': '考拉游记',
            'html': '<p>正文第一段，来自详情接口。</p><p>正文第二段。</p>',
        })
        binding = self.make_adapter(crawler)
        binding.status_cache['307837152'] = {
            'id': 307837152,
            'title': '我与考拉有个约会 澳洲：第三次的遇见5',
            'description': '丁丁：<br/>我们都希望能提高自己的机会成本。',
            'text': '',
            'target': '/1720252828/307837152',
        }
        result = binding.item_detail({
            'id': '307837152',
            'url': 'https://xueqiu.com/1720252828/307837152',
            'title': '我与考拉有个约会 澳洲：第三次的遇见5',
            'imageMode': 'none',
        })
        self.assertIn('正文第一段，来自详情接口', result['item']['bodyMd'])
        self.assertEqual(result['item']['detailRoute'], 'api')
        self.assertEqual([call[0] for call in crawler.calls], ['fetch_status_detail'])

    def test_column_article_falls_back_to_dom_when_status_api_blocked(self):
        """详情 JSON 被风控拦截时，专栏长文仍应走一次 DOM 兜底。"""
        crawler = FakeCrawler(status_detail=None, dom_detail={
            'ok': True,
            'title': '考拉游记',
            'html': '<p>DOM 兜底拿到的完整正文</p>',
        })
        binding = self.make_adapter(crawler)
        binding.status_cache['308667915'] = {
            'id': 308667915,
            'title': '我与考拉有个约会 澳洲：第三次的遇见6',
            'description': '读者：<br/>请问墨尔本有哪些值得去的图书馆？',
            'target': '/1720252828/308667915',
        }
        result = binding.item_detail({
            'id': '308667915',
            'url': 'https://xueqiu.com/1720252828/308667915',
            'title': '我与考拉有个约会 澳洲：第三次的遇见6',
            'imageMode': 'none',
        })
        self.assertIn('DOM 兜底拿到的完整正文', result['item']['bodyMd'])
        self.assertEqual(result['item']['detailRoute'], 'dom')
        self.assertEqual([call[0] for call in crawler.calls], ['fetch_status_detail', 'fetch_detail'])

    def test_html_without_readable_text_triggers_detail_fetch(self):
        """列表缓存里只有空标签/图片时，不能当作正文完整而跳过补详情。"""
        crawler = FakeCrawler(status_detail={
            'ok': True,
            'title': '带图长文',
            'html': '<p>详情接口补全的文字</p>',
        })
        binding = self.make_adapter(crawler)
        binding.status_cache['309287508'] = {
            'id': 309287508,
            'description': '<p><br/></p>',
            'text': '',
        }
        result = binding.item_detail({
            'id': '309287508',
            'url': 'https://xueqiu.com/1720252828/309287508',
            'imageMode': 'none',
        })
        self.assertIn('详情接口补全的文字', result['item']['bodyMd'])
        self.assertEqual(result['item']['detailRoute'], 'api')

    def test_blocked_status_api_fails_fast_without_navigation(self):
        """PC 雪球返回 567 安全拦截时，别再逐篇导航详情页、也别静默写空正文。"""
        crawler = FakeCrawler(status_detail={
            'ok': False,
            'blocked': True,
            'error': 'HTTP 567 非 JSON（访问提示）',
        })
        binding = self.make_adapter(crawler)
        binding.status_cache['307837152'] = {
            'id': 307837152,
            'title': '考拉游记',
            'description': '读者提问片段',
            'target': '/1720252828/307837152',
        }
        with self.assertRaises(CrawlerError) as ctx:
            binding.item_detail({
                'id': '307837152',
                'url': 'https://xueqiu.com/1720252828/307837152',
                'imageMode': 'none',
            })
        self.assertIn('雪球', str(ctx.exception))
        self.assertEqual([call[0] for call in crawler.calls], ['fetch_status_detail'],
                         '已被拦截时不该再尝试 DOM 兜底')

    def test_source_list_populates_status_cache(self):
        statuses = [
            {'id': 2001, 'description': '<p>甲正文</p>', 'target': '/statuses/2001',
             'created_at': 1700000000000, 'like_count': 1, 'reply_count': 2},
            {'id': 2002, 'description': '<p>乙正文</p>', 'target': '/statuses/2002',
             'created_at': 1700000001000, 'like_count': 3, 'reply_count': 4},
        ]
        crawler = FakeCrawler(timelines=[(1, statuses)])
        binding = self.make_adapter(crawler)
        binding.source_list({'kind': 'answer', 'target': '1720252828'})
        self.assertEqual(sorted(binding.status_cache.keys()), ['2001', '2002'])
        result = binding.item_detail({
            'id': '2001',
            'url': 'https://xueqiu.com/statuses/2001',
            'imageMode': 'none',
        })
        self.assertIn('甲正文', result['item']['bodyMd'])
        self.assertEqual(result['item']['createdAt'], 1700000000000)
        self.assertEqual(result['item']['voteup'], 1)
        self.assertEqual(result['item']['commentCount'], 2)
        self.assertEqual([call[0] for call in crawler.calls], ['iter_timeline'])


if __name__ == '__main__':
    unittest.main()
