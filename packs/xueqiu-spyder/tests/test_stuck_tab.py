"""卡死标签回归测试（复现 2026-12-30 08:11 的「引擎 90000ms 无响应」）。

当时雪球后台 Chrome 的第一个标签卡在《创业者笔记》暂时下线详情页，
_usable_page() 盲选它、page.evaluate() 又没有超时，导致第一篇正文永久等待。
"""
import os
import sys
import unittest
from unittest.mock import patch

PACK_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACK_DIR not in sys.path:
    sys.path.insert(0, PACK_DIR)

import adapter as adapter_module
import book_crawler as bc
import crawler as crawler_module


class FakeCDPSession:
    def __init__(self, page):
        self.page = page

    def send(self, _method, params):
        self.page.last_timeout = params.get('timeout')
        if not self.page.healthy:
            raise RuntimeError('CDP timeout')
        return {'result': {'value': self.page.eval_result}}

    def detach(self):
        pass


class FakePage:
    def __init__(self, url, healthy=True, eval_result=2):
        self.url = url
        self.healthy = healthy
        self.eval_result = eval_result
        self.closed = False
        self.last_timeout = None
        self.context = None

    def is_closed(self):
        return self.closed

    def goto(self, _url, **_kwargs):
        pass

    def wait_for_selector(self, *_a, **_kw):
        pass

    def close(self, timeout=None):
        self.closed = True


class FakeContext:
    def __init__(self, pages):
        self.pages = pages
        for page in pages:
            page.context = self

    def new_cdp_session(self, page):
        return FakeCDPSession(page)

    def new_page(self):
        page = FakePage('https://xueqiu.com/')
        page.context = self
        self.pages.append(page)
        return page


class FakeBrowser:
    def __init__(self, pages):
        self.contexts = [FakeContext(pages)]


class StuckTabTest(unittest.TestCase):
    def test_status_detail_never_reuses_first_stuck_tab(self):
        stuck = FakePage('https://www.xueqiu.com/1116348119/239459947', healthy=False)
        home = FakePage('https://xueqiu.com/', eval_result={'ok': True, 'html': '<p>正文</p>'})
        crawler = bc.BookCrawler.__new__(bc.BookCrawler)
        crawler._browser = FakeBrowser([stuck, home])
        crawler._page = None
        with patch('book_crawler.pacer.wait'):
            result = crawler.fetch_status_detail('422732815')
        self.assertEqual(result, {'ok': True, 'html': '<p>正文</p>'})
        self.assertTrue(stuck.closed, '卡死的详情页标签必须被关掉')
        self.assertIs(crawler._page, home)
        self.assertEqual(home.last_timeout, 15000, '详情求值必须限时，不能无限等待')

    def test_status_eval_timeout_returns_none_and_resets_page(self):
        page = FakePage('https://xueqiu.com/', healthy=False)
        crawler = bc.BookCrawler.__new__(bc.BookCrawler)
        crawler._browser = FakeBrowser([page])
        crawler._page = page
        with patch('book_crawler.pacer.wait'):
            self.assertIsNone(crawler.fetch_status_detail('422732815'))
        self.assertIsNone(crawler._page, '求值超时的标签下次要重建')

    def test_detail_goto_timeout_does_not_eval_hung_page_unbounded(self):
        page = FakePage('https://www.xueqiu.com/1116348119/239459947', healthy=False)
        crawler = bc.BookCrawler.__new__(bc.BookCrawler)
        crawler._browser = FakeBrowser([page])
        crawler._detail_page = page

        def timeout_goto(_url, **_kwargs):
            raise TimeoutError('Page.goto: Timeout 25000ms exceeded')

        with patch.object(page, 'goto', side_effect=timeout_goto):
            result = crawler._fetch_detail_once('https://xueqiu.com/1116348119/239459947')
        self.assertEqual(result, {})
        self.assertTrue(page.closed)
        self.assertEqual(page.last_timeout, crawler_module.PROBE_TIMEOUT_MS,
                         '超时后只允许限时探一次风控页，不能无超时求值')

    def test_crawler_alive_retries_transient_cookies_error(self):
        """cookies() 偶发失败不应立刻判「连接已断」，否则每篇都重建 Playwright 驱动并卡死 Chrome。"""
        calls = []

        class FakeCtx:
            def cookies(self):
                calls.append(1)
                if len(calls) == 1:
                    raise RuntimeError('Target temporarily unavailable')
                return []

        class FakeBrowser:
            contexts = [FakeCtx()]

            def is_connected(self):
                return True

        crawler = type('C', (), {'_browser': FakeBrowser()})()
        self.assertTrue(adapter_module.Adapter._crawler_alive(crawler))
        self.assertEqual(len(calls), 2, '瞬时错误应重试一次')

        class DeadCtx:
            def cookies(self):
                raise RuntimeError('Browser has been closed')

        dead = type('C', (), {'_browser': type('B', (), {
            'contexts': [DeadCtx()], 'is_connected': lambda self: True,
        })()})()
        self.assertFalse(adapter_module.Adapter._crawler_alive(dead))

    def test_bounded_eval_reuses_cdp_session(self):
        sessions = []

        class FakeCDPSession:
            def __init__(self):
                sessions.append(self)

            def send(self, method, params):
                return {'result': {'value': 2}}

        class FakeContext:
            def new_cdp_session(self, page):
                return FakeCDPSession()

        class FakePage:
            def __init__(self):
                self.context = FakeContext()

        page = FakePage()
        self.assertEqual(crawler_module.bounded_eval(page, '1+1'), 2)
        self.assertEqual(crawler_module.bounded_eval(page, '1+1'), 2)
        self.assertEqual(len(sessions), 1, '每页只应建立一个 CDP 会话')

    def test_page_scripts_have_fetch_abort_timeout(self):
        for js in (bc._STATUS_DETAIL_JS, bc._TIMELINE_JS, bc._COLUMN_JS, bc._IMAGE_DATA_URL_JS):
            self.assertIn('AbortController', js)
            self.assertIn('setTimeout', js)
            self.assertIn('signal: ctrl.signal', js)
            self.assertIn('clearTimeout(timer)', js)


if __name__ == '__main__':
    unittest.main()
