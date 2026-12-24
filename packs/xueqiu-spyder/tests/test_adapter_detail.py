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
            'title': '完整文章',
            'description': '<p>这是列表里已经给全的正文内容。</p>',
            'text': '',
        }
        result = binding.item_detail({
            'id': '1001',
            'url': 'https://xueqiu.com/1720252828/1001',
            'title': '完整文章',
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

    def test_source_list_populates_status_cache(self):
        statuses = [
            {'id': 2001, 'title': '甲', 'description': '<p>甲正文</p>', 'target': '/1720252828/2001',
             'created_at': 1700000000000, 'like_count': 1, 'reply_count': 2},
            {'id': 2002, 'title': '乙', 'description': '<p>乙正文</p>', 'target': '/1720252828/2002',
             'created_at': 1700000001000, 'like_count': 3, 'reply_count': 4},
        ]
        crawler = FakeCrawler(timelines=[(1, statuses)])
        binding = self.make_adapter(crawler)
        binding.source_list({'kind': 'article', 'target': '1720252828'})
        self.assertEqual(sorted(binding.status_cache.keys()), ['2001', '2002'])
        result = binding.item_detail({
            'id': '2001',
            'url': 'https://xueqiu.com/1720252828/2001',
            'title': '甲',
            'imageMode': 'none',
        })
        self.assertIn('甲正文', result['item']['bodyMd'])
        self.assertEqual(result['item']['createdAt'], 1700000000000)
        self.assertEqual(result['item']['voteup'], 1)
        self.assertEqual(result['item']['commentCount'], 2)
        self.assertEqual([call[0] for call in crawler.calls], ['iter_timeline'])


if __name__ == '__main__':
    unittest.main()
