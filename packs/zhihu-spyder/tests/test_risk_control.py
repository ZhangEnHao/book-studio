"""知乎风控下的账户安全测试（公开接口 HttpDriver.item_detail / Adapter.item_detail / ZhihuSession._is_login_wall）。

真机教训（2026-12-22 观察者毛豆赞同合集）：风控时 HTTP 内容页反复 403、
浏览器页面 200 却没有正文，旧实现逐篇重试 471 次，把账号限制越撞越死。
"""
import os
import sys
import unittest

PACK_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACK_DIR not in sys.path:
    sys.path.insert(0, PACK_DIR)

import adapter as adapter_module
import http_driver as http_driver_module
from session import ZhihuSession


class FakeSink:
    def __init__(self):
        self.logs = []

    def log(self, msg, **kwargs):
        self.logs.append((msg, kwargs.get('level'), kwargs.get('scope')))

    def progress(self, *args, **kwargs):
        pass

    def stats(self, **kwargs):
        pass


class FakeCrawler:
    def __init__(self, body=''):
        self.body = body
        self.calls = []

    def fetch_detail(self, item):
        self.calls.append(item['id'])
        return {
            'content_html': '<p>%s</p>' % self.body if self.body else '',
            'title': '',
            'author': '',
            'voteup': 0,
            'comment_count': 0,
        }, 'ssr' if self.body else ''

    def fetch_binary(self, url, referer=None):
        return None


class FakeHttpDriver:
    def __init__(self, available=True):
        self.available_flag = available
        self.calls = []

    def available(self):
        return self.available_flag

    def http_available(self):
        return self.available_flag

    def item_detail(self, kind, item_id, url, image_mode='hd', assets_dir=''):
        self.calls.append(item_id)
        return {'item': {'bodyMd': '来自 HTTP 的正文'}}


class HttpDriverBlockTest(unittest.TestCase):
    def test_403_on_content_page_disables_http_for_rest_of_run(self):
        sink = FakeSink()
        driver = http_driver_module.HttpDriver(sink=sink, cookie='z_c0=fake', delay=0.01)
        # 真实 _request 会把 403 转成 SignatureRequired（fatal，不重试）
        driver._request = lambda *a, **kw: (_ for _ in ()).throw(
            http_driver_module.SignatureRequired('HTTP 403：需要签名或登录')
        )
        with self.assertRaises(http_driver_module.SignatureRequired):
            driver.item_detail('answer', '1', 'https://www.zhihu.com/question/1/answer/1')
        self.assertFalse(driver.http_available(), '内容页 403 后本轮应停用 HTTP，不再逐篇撞风控')
        self.assertTrue(any('不再逐篇' in msg for msg, _, _ in sink.logs))


class AdapterRiskControlTest(unittest.TestCase):
    def make_adapter(self, driver=None, crawler=None):
        binding = adapter_module.Adapter(sink=FakeSink())
        binding.http = driver
        binding.crawler = crawler
        binding.session = object() if crawler is not None else None
        binding._ensure_crawler = lambda: crawler
        return binding

    def test_skips_http_driver_once_blocked(self):
        driver = FakeHttpDriver(available=False)
        crawler = FakeCrawler(body='浏览器回落的真实正文内容，长度足够证明正文已经抓到。')
        binding = self.make_adapter(driver=driver, crawler=crawler)
        result = binding.item_detail({
            'id': '1', 'kind': 'answer', 'url': 'https://www.zhihu.com/question/1/answer/1',
            'imageMode': 'none', 'driver': 'auto',
        })
        self.assertEqual(driver.calls, [], 'HTTP 已被判定不可用时不再逐篇请求')
        self.assertEqual(crawler.calls, ['1'])
        self.assertIn('浏览器回落', result['item']['bodyMd'])

    def test_consecutive_empty_details_raise_risk_control_error(self):
        crawler = FakeCrawler(body='')
        binding = self.make_adapter(driver=None, crawler=crawler)
        with self.assertRaisesRegex(adapter_module.RiskControlError, '风控'):
            for index in range(1, 6):
                binding.item_detail({
                    'id': str(index), 'kind': 'answer',
                    'url': 'https://www.zhihu.com/question/1/answer/%s' % index,
                    'imageMode': 'none', 'driver': 'browser',
                })
        self.assertEqual(len(crawler.calls), 3, '连续 3 篇空正文即停，不再逐篇撞风控')

    def test_isolated_empty_body_then_recovery_does_not_stop(self):
        crawler = FakeCrawler(body='正常正文内容')
        binding = self.make_adapter(driver=None, crawler=crawler)
        binding.item_detail({
            'id': '1', 'kind': 'answer', 'url': 'https://www.zhihu.com/question/1/answer/1',
            'imageMode': 'none', 'driver': 'browser',
        })
        crawler.body = ''
        binding.item_detail({
            'id': '2', 'kind': 'answer', 'url': 'https://www.zhihu.com/question/1/answer/2',
            'imageMode': 'none', 'driver': 'browser',
        })
        crawler.body = '正常正文内容'
        binding.item_detail({
            'id': '3', 'kind': 'answer', 'url': 'https://www.zhihu.com/question/1/answer/3',
            'imageMode': 'none', 'driver': 'browser',
        })
        self.assertEqual(len(crawler.calls), 3)


class LoginWallTest(unittest.TestCase):
    def test_detects_risk_control_verification_page(self):
        class FakePage:
            def evaluate(self, script):
                return '安全验证\n请完成人机验证后继续访问'

        self.assertTrue(ZhihuSession._is_login_wall(FakePage()))

    def test_normal_content_page_is_not_login_wall(self):
        class FakePage:
            def evaluate(self, script):
                return '如何评价某件事？\n答主：某用户\n退出登录'

        self.assertFalse(ZhihuSession._is_login_wall(FakePage()))


if __name__ == '__main__':
    unittest.main()
