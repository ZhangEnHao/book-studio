"""雪球封面合成测试：包根 cover.py 必须被联网（adapter）与离线（宿主直调）两条路径共用。

回归点：
- adapter 的 sys.path 顺序若把 vendor/ 排在包根前面，`import cover` 会拿到 skill 副本
  （`compose_cover` 没有 `style` 参数），封面合成报 TypeError、EPUB 只剩文字封面页；
- 宿主离线重排直接找包根 `cover.py`，包根没有它时也会跳过合成。
"""
import os
import shutil
import sys
import tempfile
import unittest
import uuid

PACK_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if PACK_DIR not in sys.path:
    sys.path.insert(0, PACK_DIR)

import adapter as adapter_module  # noqa: E402

try:
    import PIL  # noqa: F401
    HAVE_PIL = True
except Exception:  # noqa: BLE001
    HAVE_PIL = False


@unittest.skipUnless(HAVE_PIL, '没有 Pillow，跳过封面合成测试')
class CoverRenderTest(unittest.TestCase):
    def setUp(self):
        # 不用 mkdtemp：它在 Windows 上带仅属主 ACL，受限环境下写不进文件
        self.tmp = os.path.join(tempfile.gettempdir(), 'xueqiu-cover-' + uuid.uuid4().hex[:8])
        os.makedirs(self.tmp, exist_ok=True)
        from PIL import Image

        self.avatar = os.path.join(self.tmp, 'avatar.jpg')
        image = Image.new('RGB', (320, 320), (40, 60, 90))
        image.save(self.avatar)
        self.binding = adapter_module.Adapter(sink=None)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_cover_module_is_pack_root_not_vendor(self):
        import cover as cover_module

        self.assertEqual(
            os.path.abspath(cover_module.__file__),
            os.path.join(PACK_DIR, 'cover.py'),
            '封面合成必须用包根 cover.py（与知乎包同一套接口），不能被 vendor/cover.py 盖住',
        )

    def test_cover_render_accepts_style_and_returns_host_contract(self):
        out_dir = os.path.join(self.tmp, 'out')
        result = self.binding.cover_render({
            'imagePath': self.avatar,
            'outDir': out_dir,
            'name': 'cover.jpg',
            'title': '天地侠影的文章合集',
            'subtitle': '最后更新：2026-12-29 12:00\n归档时间：2026-12-29 17:00',
            'style': 'blur',
        })
        self.assertTrue(os.path.isfile(os.path.join(out_dir, 'cover.jpg')))
        self.assertEqual((result['width'], result['height']), (1200, 1725))
        self.assertEqual(result['style'], 'blur')
        self.assertGreater(result['titleSize'], 0)
        self.assertGreater(result['subtitleSize'], 0)
        self.assertTrue(result['titleLines'])
        self.assertTrue(result['subtitleLines'])
        self.assertEqual(len(result['imageBox']), 4)
        self.assertIn(result['ink'], ('dark', 'light'))


if __name__ == '__main__':
    unittest.main()
