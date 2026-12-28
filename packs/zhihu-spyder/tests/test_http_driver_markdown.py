"""HTTP-SSR 正文 HTML → Markdown 的图片转换回归。

真机教训（猎人海外安全防御 / 观察者毛豆）：同一张图在回答里同一位置连出两次，
原因是把懒加载图与 <noscript> 兜底图（或同一 <img> 的多个图片属性）各转了一次。
"""
import os
import sys
import unittest

PACK_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACK_DIR not in sys.path:
    sys.path.insert(0, PACK_DIR)

import http_driver


class HtmlToMarkdownImageTest(unittest.TestCase):
    def test_noscript_fallback_does_not_duplicate_lazy_image(self):
        url = 'https://picx.zhimg.com/50/v2-abc_720w.jpg?source=2c26e567'
        html = (
            '<p>前面</p>'
            '<figure><img src="data:image/svg+xml;base64,AAAA" data-actualsrc="%s" /></figure>'
            '<noscript><img src="%s" /></noscript>'
            '<p>后面</p>'
        ) % (url, url)
        md = http_driver._html_to_markdown(html)
        self.assertEqual(md.count('![](%s)' % url), 1, md)
        self.assertIn('前面', md)
        self.assertIn('后面', md)


if __name__ == '__main__':
    unittest.main()
