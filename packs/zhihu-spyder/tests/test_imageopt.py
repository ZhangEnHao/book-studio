"""长动图压缩回归：大量帧的 GIF 不能把 Pillow/libwebp 拖垮或撑爆内存。"""

import io
import random
import tempfile
import time
import unittest

from PIL import Image, ImageDraw

import sys
import os

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from imageopt import optimize_animated  # noqa: E402


class AnimatedGifTest(unittest.TestCase):
    def test_long_gif_optimizes_quickly(self):
        rng = random.Random(42)
        frames = []
        for i in range(120):
            frame = Image.new("RGB", (360, 210))
            frame.putdata([(rng.randrange(256), rng.randrange(256), rng.randrange(256)) for _ in range(360 * 210)])
            ImageDraw.Draw(frame).ellipse((i * 2, 40, i * 2 + 60, 120), fill=(230, 180, 60))
            frames.append(frame)
        with tempfile.TemporaryFile() as fp:
            frames[0].save(fp, "GIF", save_all=True, append_images=frames[1:], duration=80, loop=0)
            fp.seek(0)
            data = fp.read()
        with Image.open(io.BytesIO(data)) as gif:
            started = time.monotonic()
            result = optimize_animated(gif, data, 1800, 84)
            elapsed = time.monotonic() - started
        self.assertIsNotNone(result, "长动图应能压成 WebP 而不是崩溃")
        self.assertLess(len(result), len(data), "压后应更小")
        self.assertLess(elapsed, 15, f"120 帧动图压缩超过 15 秒（{elapsed:.1f}s），会拖垮成书")


if __name__ == "__main__":
    unittest.main()
