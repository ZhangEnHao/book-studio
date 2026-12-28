"""知乎水印副本的视觉去重回归。

真机教训：同一张截图被知乎按不同用户水印生成为两个不同 v2-<hash> 地址、
不同字节的 JPEG，正文同一位置连插两次；只按 URL / 字节哈希去重全部漏掉。
"""
import os
import sys
import unittest

PACK_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACK_DIR not in sys.path:
    sys.path.insert(0, PACK_DIR)

from PIL import Image, ImageDraw

import image_dedupe


def make_image(watermark_text="", extra_line=False):
    img = Image.new("RGB", (600, 400), (250, 250, 250))
    draw = ImageDraw.Draw(img)
    draw.rectangle((40, 40, 420, 200), fill=(60, 120, 200))
    draw.text((60, 60), "hello world", fill=(255, 255, 255))
    if extra_line:
        draw.rectangle((40, 220, 300, 235), fill=(20, 20, 20))
    if watermark_text:
        draw.text((430, 370), watermark_text, fill=(0, 0, 0))
    return img


class VisualDedupeTest(unittest.TestCase):
    def test_watermarked_copy_maps_to_smallest_original(self):
        a = image_dedupe.make_record("a.jpg", 1000, make_image("知乎用户"))
        b = image_dedupe.make_record("b.jpg", 900, make_image("知乎 @菲律宾安防调查"))
        c = image_dedupe.make_record("c.jpg", 800, make_image("知乎用户", extra_line=True))
        mapping, stats = image_dedupe.plan_records([a, b, c])
        self.assertEqual(mapping, {"a.jpg": "b.jpg"}, "水印副本应合并到体积更小的那张")
        self.assertNotIn("c.jpg", mapping, "画面内容不同的图片不能被误合并")
        self.assertEqual(stats["input"], 3)
        self.assertEqual(stats["merged"], 1)


if __name__ == "__main__":
    unittest.main()
