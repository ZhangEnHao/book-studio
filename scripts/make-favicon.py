"""生成应用图标资产（`src/web/favicon.png` 与预览图）。

图标主源是用户提供的图片 `assets/app-icon-source.png`；
这里只负责把它按页签尺寸输出为 PNG，并同步一份品牌预览图。

用法：
    python scripts/make-favicon.py
产物：
    src/web/favicon.png                    构建时拷到 dist/web/，由 index.html 引用
    assets/app-icon-preview.png            192×192 品牌预览
"""
import os

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SOURCE = os.path.join(ROOT, "assets", "app-icon-source.png")
OUT_FILE = os.path.join(ROOT, "src", "web", "favicon.png")
PREVIEW_FILE = os.path.join(ROOT, "assets", "app-icon-preview.png")
BASE = 96


def main():
    icon = Image.open(SOURCE).convert("RGBA")
    os.makedirs(os.path.dirname(OUT_FILE), exist_ok=True)
    icon.resize((BASE, BASE), Image.Resampling.LANCZOS).save(OUT_FILE, "PNG")
    icon.save(PREVIEW_FILE, "PNG")
    print(f"favicon.png {BASE} → {os.path.relpath(OUT_FILE, ROOT)}")
    print(f"app-icon-preview.png {icon.width} → {os.path.relpath(PREVIEW_FILE, ROOT)}")


if __name__ == "__main__":
    main()
