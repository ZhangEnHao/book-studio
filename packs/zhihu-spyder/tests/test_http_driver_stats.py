"""HTTP-SSR 详情页赞数/评论数回归。

真机教训（猎人海外安全防御 / 一盘脆哨等）：HTTP 模式取正文走 js-initialData 时，
SSR 实体里没有 voteup_count/comment_count，代码直接写 0，导致成书里全部是「赞同 0 · 评论 0」。
浏览器驱动早已从页面按钮补齐（vendor/zhihu_crawler.py 的 _DOM_STATS_JS），
HTTP 驱动必须读同样的按钮文案，否则两条抓取路径结果不一致。
"""
import os
import sys
import unittest

PACK_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACK_DIR not in sys.path:
    sys.path.insert(0, PACK_DIR)

import http_driver


class _Sink:
    def log(self, *args, **kwargs):
        pass

    def progress(self, *args, **kwargs):
        pass


class HtmlStatsTest(unittest.TestCase):
    def test_vote_and_comment_buttons(self):
        html = (
            '<button class="VoteButton VoteButton--up" aria-label="赞同 1,234">'
            '<svg></svg><span>赞同 1,234</span></button>'
            '<button class="Button" data-za-detail-view-element_name="Comment">'
            '<span>56 条评论</span></button>'
        )
        self.assertEqual(http_driver._stats_from_html(html), (1234, 56))

    def test_wan_and_k_units(self):
        html = (
            '<button class="VoteButton VoteButton--up"><span>赞同 1.2 万</span></button>'
            '<div id="comment-count">3,456 条评论</div>'
        )
        self.assertEqual(http_driver._stats_from_html(html), (12000, 3456))
        html2 = (
            '<button class="VoteButton VoteButton--up"><span>已赞同 12k</span></button>'
            '<button aria-label="78 条评论"><span>评论</span></button>'
        )
        self.assertEqual(http_driver._stats_from_html(html2), (12000, 78))

    def test_script_json_does_not_pollute(self):
        html = (
            '<script id="js-initialData">{"voteup_count": 99999, "comment_count": 88888}</script>'
            '<p>正文里有 2024 年的数字</p>'
        )
        self.assertEqual(http_driver._stats_from_html(html), (0, 0))

    def test_detail_payload_fills_missing_counts_from_html(self):
        driver = http_driver.HttpDriver(_Sink())
        html = (
            '<script id="js-initialData">{"initialState":{"entities":{"articles":{"700056180":'
            '{"id":"700056180","content":"<p>正文</p>","title":"文章标题"}}}}}</script>'
            '<button class="VoteButton VoteButton--up"><span>赞同 321</span></button>'
            '<button class="Button"><span>45 条评论</span></button>'
        )
        payload = driver._detail_payload(
            'article', '700056180', 'https://zhuanlan.zhihu.com/p/700056180',
            {'content': '<p>正文</p>', 'title': '文章标题'}, 'http-ssr', html_text=html,
        )
        self.assertEqual(payload['voteup'], 321)
        self.assertEqual(payload['commentCount'], 45)

    def test_detail_payload_keeps_api_counts(self):
        driver = http_driver.HttpDriver(_Sink())
        payload = driver._detail_payload(
            'answer', '42', 'https://www.zhihu.com/question/1/answer/42',
            {'content': '<p>正文</p>', 'voteup_count': 7, 'comment_count': 2}, 'http-api',
        )
        self.assertEqual(payload['voteup'], 7)
        self.assertEqual(payload['commentCount'], 2)


if __name__ == '__main__':
    unittest.main()
