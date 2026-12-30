"""雪球浏览器单实例与最小化启动守卫测试（纯函数判定，不真启 Chrome）。

考虑账户安全：保留独立持久化配置与真实（非无头）Chrome 指纹，
只做到「已有调试端口就不重复拉起」「新拉起时最小化不抢焦点」「跳过卡死标签页」。
"""
import os
import sys
import unittest

PACK_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACK_DIR not in sys.path:
    sys.path.insert(0, PACK_DIR)

import crawler as crawler_module


class FakeCDPSession:
    def __init__(self, page):
        self.page = page

    def send(self, method, params):
        if method != "Runtime.evaluate":
            raise AssertionError(method)
        self.page.last_timeout = params.get("timeout")
        if not self.page.healthy:
            raise RuntimeError("CDP Runtime.evaluate timeout")
        return {"result": {"value": 2}}

    def detach(self):
        pass


class FakePage:
    def __init__(self, url, healthy=True):
        self.url = url
        self.healthy = healthy
        self.closed = False
        self.last_timeout = None
        self.context = None

    def is_closed(self):
        return self.closed

    def close(self, timeout=None):
        self.closed = True


class FakeContext:
    def __init__(self, pages=None):
        self.pages = pages or []
        self.created = []
        for page in self.pages:
            page.context = self

    def new_cdp_session(self, page):
        return FakeCDPSession(page)

    def new_page(self):
        page = FakePage("https://xueqiu.com/")
        page.context = self
        self.pages.append(page)
        self.created.append(page)
        return page


class ChromeLaunchGuardTest(unittest.TestCase):
    def test_chrome_command_is_minimized_and_not_headless(self):
        cmd = crawler_module.chrome_launch_command(
            "C:/Program Files/Google/Chrome/Application/chrome.exe", 9224, "C:/data/xueqiu-profile"
        )
        self.assertEqual(cmd[0], "C:/Program Files/Google/Chrome/Application/chrome.exe")
        self.assertIn("--remote-debugging-port=9224", cmd)
        self.assertIn("--user-data-dir=C:/data/xueqiu-profile", cmd)
        self.assertIn("--start-minimized", cmd)
        self.assertIn("--no-first-run", cmd)
        self.assertFalse(any("--headless" in arg for arg in cmd), "不用无头模式，避免风控与账号受限")

    def test_should_launch_chrome_only_when_cdp_absent(self):
        self.assertFalse(crawler_module.should_launch_chrome(True))
        self.assertTrue(crawler_module.should_launch_chrome(False))

    def test_wait_for_cdp_polls_until_ready_without_fixed_delay(self):
        probes = [False, False, True]
        sleeps = []
        ok = crawler_module.wait_for_cdp(lambda: probes.pop(0), timeout=2.0, sleeper=sleeps.append)
        self.assertTrue(ok)
        self.assertEqual(len(sleeps), 2, "只按实际就绪次数轮询，不固定等 3 秒")
        self.assertFalse(crawler_module.wait_for_cdp(lambda: False, timeout=0.02, sleeper=lambda _s: None))

    def test_pick_healthy_page_skips_frozen_tab_and_reuses_good_one(self):
        frozen = FakePage("https://xueqiu.com/1720252828/313276049", healthy=False)
        good = FakePage("https://xueqiu.com/")
        ctx = FakeContext([frozen, good])
        self.assertIs(crawler_module.pick_healthy_page(ctx), good)
        self.assertTrue(frozen.closed, "卡死标签应关掉，避免下轮复用")
        self.assertEqual(frozen.last_timeout, crawler_module.PROBE_TIMEOUT_MS, "探活必须限时")

    def test_pick_healthy_page_opens_new_page_when_all_frozen(self):
        frozen = FakePage("https://xueqiu.com/1720252828/313276049", healthy=False)
        ctx = FakeContext([frozen])
        page = crawler_module.pick_healthy_page(ctx)
        self.assertIsNot(page, frozen)
        self.assertEqual(len(ctx.created), 1)

    def test_bounded_eval_passes_timeout_and_runs_js(self):
        good = FakePage("https://xueqiu.com/")
        ctx = FakeContext([good])
        self.assertEqual(crawler_module.bounded_eval(good, "1+1", timeout_ms=4321), 2)
        self.assertEqual(good.last_timeout, 4321)


if __name__ == "__main__":
    unittest.main()
