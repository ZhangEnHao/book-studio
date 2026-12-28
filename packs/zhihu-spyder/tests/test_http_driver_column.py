"""销号账号（410/310000）与专栏抓取的 HTTP 驱动回归。

公开接缝：HttpDriver.profile / column_profile / column_items 对本地假 HTTP 服务器。
真机教训：已注销账号的 /api/v4/members/<token>/answers 返回 HTTP 410 + 310000
AccountDestroyError；旧实现把它当网络抖动重试 3 次，profile 还会回落到 SSR
报「需要签名或登录」，把「账号已注销」说成用户没登录。
"""
import http.server
import json
import os
import socketserver
import sys
import threading
import unittest

PACK_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACK_DIR not in sys.path:
    sys.path.insert(0, PACK_DIR)

import http_driver


class _Sink:
    def __init__(self):
        self.logs = []

    def log(self, msg, **kwargs):
        self.logs.append((msg, kwargs.get("level"), kwargs.get("scope")))

    def progress(self, *args, **kwargs):
        pass

    def stats(self, **kwargs):
        pass


class _Server:
    """可编排路由的本地知乎假服务器。"""

    def __init__(self, routes):
        self.routes = routes
        self.requests = []
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                outer.requests.append(self.path)
                status, body = outer.routes(self.path)
                if isinstance(body, str):
                    body = body.replace("__BASE__", outer.base_url)
                raw = body if isinstance(body, bytes) else body.encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def log_message(self, *args):
                pass

        self.httpd = socketserver.TCPServer(("127.0.0.1", 0), Handler)
        self.httpd.allow_reuse_address = True
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.base_url = "http://127.0.0.1:%d" % self.httpd.server_address[1]

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def _driver(base_url, cookie="z_c0=fake; d_c0=fake-dc0", retries=3):
    old = http_driver.ZHIHU_HOME
    http_driver.ZHIHU_HOME = base_url
    driver = http_driver.HttpDriver(_Sink(), cookie=cookie, delay=0.05, retries=retries)
    return driver, old


def _destroyed(path):
    if "/members/" in path:
        return 410, json.dumps({
            "error": {"message": "该账号已注销", "code": 310000, "name": "AccountDestroyError"}
        }, ensure_ascii=False)
    if "/people/" in path:
        return 403, "<html>zse-ck challenge</html>"
    return 404, json.dumps({"error": {"name": "NotFound", "message": "no route"}})


def _column_routes(path):
    if path.startswith("/api/columns/zhuanlan-c1"):
        return 200, json.dumps({
            "id": "zhuanlan-c1",
            "title": "我的专栏",
            "description": "专栏简介",
            "image_url": "https://pic1.zhimg.com/column.jpg",
            "articles_count": 0,
            "items_count": 4,
            "followers": 123,
        }, ensure_ascii=False)
    if path.startswith("/api/v4/columns/zhuanlan-c1/articles"):
        # 实测专栏里多是回答：/articles 永远为空
        return 200, json.dumps({"data": [], "paging": {"is_end": True, "totals": 0, "next": ""}})
    if path.startswith("/api/v4/columns/zhuanlan-c1/items"):
        if "offset=0" in path:
            return 200, json.dumps({
                "data": [
                    {
                        "id": "700056180",
                        "type": "answer",
                        "created_time": 1600000000,
                        "voteup_count": 321,
                        "comment_count": 45,
                        "question": {"id": "888", "title": "为什么专栏里也会有回答？"},
                        "author": {"name": "作者甲", "url_token": "author-a"},
                    },
                    {
                        "id": "700056181",
                        "type": "article",
                        "title": "第一篇文章",
                        "created": 1600003600,
                        "voteup_count": 7,
                        "comment_count": 2,
                        "author": {"name": "作者乙", "url_token": "author-b"},
                    },
                    {
                        "id": "9990001",
                        "type": "zvideo",
                        "title": "一条视频（不支持，应跳过而不是抛错）",
                        "created": 1600000100,
                    },
                ],
                "paging": {
                    "is_end": False,
                    "totals": 4,
                    "next": "__BASE__/api/v4/columns/zhuanlan-c1/items?offset=20&limit=20",
                },
            }, ensure_ascii=False)
        return 200, json.dumps({
            "data": [{
                "id": "700056182",
                "type": "pin",
                "excerpt_title": "一条想法",
                "created": 1600007200,
                "like_count": 3,
                "comment_count": 0,
                "author": {"name": "作者丙", "url_token": "author-c"},
            }],
            "paging": {"is_end": True, "totals": 4, "next": ""},
        }, ensure_ascii=False)
    return 404, json.dumps({"error": {"name": "NotFound", "message": "no route"}})


class AccountDestroyedTest(unittest.TestCase):
    def test_profile_raises_account_destroyed_without_retry_or_ssr_fallback(self):
        server = _Server(_destroyed)
        driver, old = _driver(server.base_url)
        try:
            with self.assertRaises(http_driver.AccountDestroyed) as ctx:
                driver.profile("https://www.zhihu.com/people/975e91d7c7a5cdccba09d4176fa71ff7")
            self.assertIn("已注销", str(ctx.exception))
            # 410 是终态：一次请求即失败，不重试、不回落 /people SSR
            self.assertEqual(len(server.requests), 1, server.requests)
        finally:
            driver.close()
            http_driver.ZHIHU_HOME = old
            server.close()

    def test_answers_list_stops_immediately_on_account_destroyed(self):
        server = _Server(_destroyed)
        driver, old = _driver(server.base_url)
        try:
            driver._json_api_blocked = True  # 强制走到成员 answers 接口路径之前也不经过 HTML 兜底
            with self.assertRaises(http_driver.AccountDestroyed):
                driver._request(
                    "%s/api/v4/members/975e91d7c7a5cdccba09d4176fa71ff7/answers" % server.base_url,
                    for_json=True,
                    kind="list",
                )
            self.assertEqual(len(server.requests), 1, server.requests)
        finally:
            driver.close()
            http_driver.ZHIHU_HOME = old
            server.close()

    def test_410_without_json_body_is_still_account_destroyed(self):
        server = _Server(lambda path: (410, ""))
        driver, old = _driver(server.base_url)
        try:
            with self.assertRaises(http_driver.AccountDestroyed):
                driver._request("%s/api/v4/members/x/answers" % server.base_url, kind="list")
        finally:
            driver.close()
            http_driver.ZHIHU_HOME = old
            server.close()

    def test_403_with_310000_json_is_account_destroyed(self):
        body = json.dumps({"error": {"code": 310000, "name": "UserRegulateError", "message": "该账号已注销"}})
        server = _Server(lambda path: (403, body))
        driver, old = _driver(server.base_url)
        try:
            with self.assertRaises(http_driver.AccountDestroyed):
                driver._request("%s/api/v4/members/x/answers" % server.base_url, kind="list")
            self.assertEqual(len(server.requests), 1)
        finally:
            driver.close()
            http_driver.ZHIHU_HOME = old
            server.close()


class ColumnDriverTest(unittest.TestCase):
    def test_resolve_column_id_accepts_column_urls_and_rejects_article_url(self):
        self.assertEqual(
            http_driver.HttpDriver.resolve_column_id("https://zhuanlan.zhihu.com/my-column"),
            "my-column",
        )
        self.assertEqual(
            http_driver.HttpDriver.resolve_column_id("https://www.zhihu.com/column/zhuanlan-c1"),
            "zhuanlan-c1",
        )
        self.assertEqual(
            http_driver.HttpDriver.resolve_column_id("https://zhuanlan.zhihu.com/column/zhuanlan-c1"),
            "zhuanlan-c1",
        )
        # 数字专栏 id 也合法（不能按作者 url_token 校验，数字会被当非法）
        self.assertEqual(http_driver.HttpDriver.resolve_column_id("33291877"), "33291877")
        with self.assertRaises(http_driver.HttpDriverError):
            http_driver.HttpDriver.resolve_column_id("https://zhuanlan.zhihu.com/p/700056180")

    def test_column_profile_returns_synthetic_author_profile(self):
        server = _Server(_column_routes)
        driver, old = _driver(server.base_url)
        try:
            profile = driver.column_profile("https://www.zhihu.com/column/zhuanlan-c1")
            self.assertEqual(profile["token"], "zhuanlan-c1")
            self.assertEqual(profile["screenName"], "我的专栏")
            # 专栏里可以是回答：总数取 items_count（articles_count 为 0 也不能当成空专栏）
            self.assertEqual(profile["articlesCount"], 4)
            self.assertEqual(profile["answersCount"], 0)
            self.assertEqual(profile["headline"], "专栏简介")
        finally:
            driver.close()
            http_driver.ZHIHU_HOME = old
            server.close()

    def test_column_items_follows_cursor_and_emits_mixed_refs(self):
        server = _Server(_column_routes)
        driver, old = _driver(server.base_url)
        try:
            items = driver.column_items("zhuanlan-c1", column_title="我的专栏")
            self.assertEqual([item["id"] for item in items], ["700056180", "700056181", "700056182"])
            self.assertEqual([item["kind"] for item in items], ["answer", "article", "pin"])
            self.assertEqual(items[0]["title"], "为什么专栏里也会有回答？")
            self.assertEqual(items[0]["question"], "为什么专栏里也会有回答？")
            self.assertEqual(items[0]["createdAt"], 1600000000000)
            self.assertEqual(items[0]["voteup"], 321)
            self.assertEqual(items[0]["commentCount"], 45)
            self.assertEqual(items[0]["author"], "作者甲")
            self.assertEqual(items[0]["authorToken"], "author-a")
            self.assertTrue(items[0]["url"].endswith("/question/888/answer/700056180"), items[0]["url"])
            self.assertEqual(items[1]["url"], "https://zhuanlan.zhihu.com/p/700056181")
            self.assertTrue(items[2]["url"].endswith("/pin/700056182"), items[2]["url"])
            self.assertEqual(items[0]["column"]["id"], "zhuanlan-c1")
            self.assertEqual(items[0]["column"]["title"], "我的专栏")
            # 走 /items 而不是 /articles（专栏里常是回答，/articles 会返回空）
            self.assertFalse(any("/columns/zhuanlan-c1/articles" in r for r in server.requests), server.requests)
            item_requests = [r for r in server.requests if "/columns/zhuanlan-c1/items" in r]
            self.assertEqual(len(item_requests), 2, item_requests)
        finally:
            driver.close()
            http_driver.ZHIHU_HOME = old
            server.close()


if __name__ == "__main__":
    unittest.main()
