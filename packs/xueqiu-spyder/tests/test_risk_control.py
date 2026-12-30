"""雪球风控急停（公开接口 Adapter.item_detail / BookCrawler.fetch_detail / iter_statuses）。

昨天实测：PC 雪球触发 HTTP 567「请求异常已被安全策略拦截」后，继续逐篇导航会延长限制。
已有的详情 JSON blocked 判断只覆盖一条路；DOM 兜底、200 空正文、列表反复风控页
也需要立刻停本轮，不要静默写空正文或跑完整轮。
"""
import os
import sys
import unittest
from unittest.mock import patch

PACK_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACK_DIR not in sys.path:
    sys.path.insert(0, PACK_DIR)

import adapter as adapter_module
from book_crawler import BookCrawler, _BLOCKED_CHECK_JS, _DETAIL_JS, _STATUS_DETAIL_JS
from crawler import CrawlerError


class FakeSink:
    def __init__(self):
        self.logs = []

    def log(self, msg, **kwargs):
        self.logs.append(msg)

    def stats(self, **kwargs):
        pass


class FakeCrawler:
    def __init__(self, status_detail=None, dom_detail=None):
        self.status_detail = status_detail
        self.dom_detail = dom_detail
        self.calls = []

    def fetch_status_detail(self, status_id):
        self.calls.append(('fetch_status_detail', status_id))
        return self.status_detail

    def fetch_detail(self, url):
        self.calls.append(('fetch_detail', url))
        return self.dom_detail


def make_adapter(crawler):
    binding = adapter_module.Adapter(sink=FakeSink())
    binding.crawler = crawler
    binding._ensure_crawler = lambda: crawler
    return binding


def detail_args(index):
    return {
        'id': str(index),
        'url': 'https://xueqiu.com/1720252828/%s' % index,
        'imageMode': 'none',
    }


class XueqiuRiskControlTest(unittest.TestCase):
    def test_dom_blocked_page_stops_run(self):
        crawler = FakeCrawler(
            status_detail={'ok': False, 'error': 'HTTP 200 非 JSON'},
            dom_detail={'ok': False, 'blocked': True, 'error': 'HTTP 567 安全策略拦截（访问提示）'},
        )
        binding = make_adapter(crawler)
        with self.assertRaisesRegex(CrawlerError, '风控|限制'):
            binding.item_detail(detail_args(1))
        self.assertEqual([call[0] for call in crawler.calls], ['fetch_status_detail', 'fetch_detail'])

    def test_consecutive_empty_bodies_stop_run(self):
        crawler = FakeCrawler(status_detail=None, dom_detail={})
        binding = make_adapter(crawler)
        with self.assertRaisesRegex(CrawlerError, '风控|限制'):
            for index in range(1, 6):
                binding.item_detail(detail_args(index))
        self.assertEqual(len(crawler.calls), 6, '连续 3 篇空正文即停（每篇详情 JSON + DOM 各一次）')

    def test_isolated_empty_body_then_recovery_does_not_stop(self):
        class SequenceCrawler(FakeCrawler):
            def __init__(self):
                super().__init__()
                self.body = '<p>这是正常的正文内容，长度足够说明抓取成功。</p>'

            def fetch_status_detail(self, status_id):
                self.calls.append(('fetch_status_detail', status_id))
                return {'ok': True, 'html': self.body}

        crawler = SequenceCrawler()
        binding = make_adapter(crawler)
        crawler.body = ''
        binding.item_detail(detail_args(1))
        crawler.body = '<p>这是正常的正文内容。</p>'
        binding.item_detail(detail_args(2))
        detail_calls = [call for call in crawler.calls if call[0] == 'fetch_status_detail']
        self.assertEqual(len(detail_calls), 2, '偶发空正文恢复后不该触发风控急停')

    def test_fetch_detail_propagates_blocked_result(self):
        class FakeCDPSession:
            def send(self, method, params):
                return {'result': {'value': {'ok': False, 'blocked': True,
                                             'error': 'HTTP 567 安全策略拦截（访问提示）'}}}

            def detach(self):
                pass

        class FakePage:
            def __init__(self, context=None):
                self.context = context

            def is_closed(self):
                return False

            def goto(self, url, **kwargs):
                pass

            def wait_for_selector(self, *a, **kw):
                pass

            def close(self, **kwargs):
                pass

        class FakeContext:
            def new_page(self):
                return FakePage(self)

            def new_cdp_session(self, page):
                return FakeCDPSession()

        crawler = BookCrawler.__new__(BookCrawler)
        crawler._browser = type('Browser', (), {'contexts': [FakeContext()]})()
        result = crawler.fetch_detail('https://xueqiu.com/1720252828/1', retries=1)
        self.assertTrue(result.get('blocked'), 'DOM 页被风控拦截时不能吞掉 blocked 标记')

    def test_detail_js_detects_blocked_page(self):
        self.assertIn('请求异常已被安全策略拦截', _DETAIL_JS)
        self.assertIn('访问提示 - 雪球', _DETAIL_JS)
        self.assertIn('Security Verification', _DETAIL_JS)
        self.assertIn('const hit = blocked(resp, text);', _STATUS_DETAIL_JS)
        self.assertIn('status === 567', _BLOCKED_CHECK_JS)
        self.assertNotIn('status === 403', _BLOCKED_CHECK_JS, '详情 JSON 403 只表示接口不可用，应继续走 DOM 兜底')

    def test_truncated_list_summary_never_counted_as_body(self):
        """详情接口与详情页都失败时，列表摘要不能当完整正文写进书里。"""
        crawler = FakeCrawler(status_detail=None, dom_detail={})
        binding = make_adapter(crawler)
        binding.status_cache['307837152'] = {
            'id': 307837152,
            'title': '考拉游记',
            'description': '<p>读者：<br/>请问墨尔本有哪些值得去的图书馆？...</p>',
            'target': '/1720252828/307837152',
        }
        with self.assertRaisesRegex(CrawlerError, '风控|限制'):
            for index in range(1, 4):
                binding.status_cache[str(308000000 + index)] = {
                    'id': 308000000 + index,
                    'title': '考拉游记',
                    'description': '<p>列表摘要...</p>',
                    'target': '/1720252828/%s' % (308000000 + index),
                }
                result = binding.item_detail(detail_args(308000000 + index))
                self.assertEqual(result['item']['bodyMd'], '', '摘要不能被当成正文返回')
                self.assertEqual(result['item']['warnings'], ['正文为空'])

    def test_http_403_detail_api_falls_back_to_dom(self):
        """详情 JSON 返回 403 unknown error 只是接口不可用，DOM 详情页仍可能拿得到正文。"""
        crawler = FakeCrawler(
            status_detail={'ok': False, 'error': 'HTTP 403 详情接口不可用'},
            dom_detail={'ok': True, 'html': '<p>DOM 兜底拿到的完整正文</p>'},
        )
        binding = make_adapter(crawler)
        result = binding.item_detail(detail_args(1))
        self.assertIn('DOM 兜底拿到的完整正文', result['item']['bodyMd'])
        self.assertEqual(result['item']['detailRoute'], 'dom')

    def test_repeated_risk_control_list_pages_stop_run(self):
        class FakeListPage:
            def goto(self, url, **kwargs):
                pass

            def wait_for_timeout(self, ms):
                pass

            def evaluate(self, js, args):
                return {'ok': False, 'error': 'HTTP 200 非 JSON（可能被风控或未登录）'}

            def close(self):
                pass

        class FakeBrowser:
            contexts = [type('Ctx', (), {'new_page': lambda self: FakeListPage()})()]

        crawler = BookCrawler.__new__(BookCrawler)
        crawler._browser = FakeBrowser()
        with patch('book_crawler.pacer.wait'):
            with self.assertRaisesRegex(CrawlerError, '风控|限制'):
                list(crawler.iter_timeline('1720252828', max_pages=6, page_size=10, delay=0.01))


if __name__ == '__main__':
    unittest.main()
