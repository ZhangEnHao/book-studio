"""生成「文集工作台」应用图标（`src/web/favicon.png`）。

设计取向（Smartisan OS 轻拟物）：
- 正方形深灰画布，内凹圆形凹槽托住一本略微逆时针旋转的摊开书；
- 低饱和蓝书封 + 暖灰白内页，书页中缝略微内凹，像被翻阅后的自然状态；
- 极简大脑从书页中缝后方长出，下缘被书页遮住约四分之一，
  只留对称轮廓与左右各 2 条不对称脑回弧线，缝隙间透出极淡暖黄光；
- 渐变只做极微明度差，描边 0.4–0.8px（以 100 单位画布计），
  投影短而柔，靠层次与遮挡体现实体感，不做符号拼贴。

所有坐标以 100×100 逻辑画布书写，先用 10× 超采样渲染再缩到 96×96，
让 0.4–0.8px 的细线在页签尺寸下依然干净、不锯齿。

用法：
    python scripts/make-favicon.py
产物：
    src/web/favicon.png                    构建时拷到 dist/web/，由 index.html 引用
"""
import math
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_FILE = os.path.join(ROOT, "src", "web", "favicon.png")
PREVIEW_FILE = os.path.join(ROOT, "assets", "app-icon-preview.png")

BASE = 96          # 页签图标尺寸
PREVIEW = 512      # 品牌预览图尺寸（给设计稿 / 展示用）
SUPERSAMPLE = 10   # 100 单位逻辑画布 × 10 = 1000px 先渲染
UNIT = SUPERSAMPLE
SIZE = 100 * UNIT
ROTATE_DEG = 2.5   # 逆时针 2–3°，取 2.5°
ROTATE_CENTER = (50 * UNIT, 54 * UNIT)


def hex_rgb(value):
    value = value.lstrip("#")
    return tuple(int(value[i:i + 2], 16) for i in (0, 2, 4))


def rgba(value, alpha=255):
    return hex_rgb(value) + (int(round(alpha)),)


def pt(p):
    return (p[0] * UNIT, p[1] * UNIT)


def cubic(p0, p1, p2, p3, steps=48):
    """把一段三次贝塞尔采样成折线，坐标单位为逻辑画布单位。"""
    out = []
    for i in range(steps + 1):
        t = i / steps
        u = 1 - t
        x = (u ** 3 * p0[0] + 3 * u * u * t * p1[0]
             + 3 * u * t * t * p2[0] + t ** 3 * p3[0])
        y = (u ** 3 * p0[1] + 3 * u * u * t * p1[1]
             + 3 * u * t * t * p2[1] + t ** 3 * p3[1])
        out.append((x, y))
    return out


def chain(start, *curves, steps=48):
    """从 start 出发，依次串接 (c1, c2, end) 贝塞尔段。"""
    points = [start]
    current = start
    for c1, c2, end in curves:
        segment = cubic(current, c1, c2, end, steps)
        points.extend(segment[1:])
        current = end
    return points


def to_px(points):
    return [(x * UNIT, y * UNIT) for x, y in points]


def mask_from_polygon(points):
    mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(mask).polygon(to_px(points), fill=255)
    return mask


def mask_from_stroke(points, width, closed=False, blur=0.0):
    mask = Image.new("L", (SIZE, SIZE), 0)
    draw = ImageDraw.Draw(mask)
    line = to_px(points)
    if closed:
        line = line + [line[0]]
    draw.line(line, fill=255, width=max(1, int(round(width * UNIT))), joint="curve")
    if blur:
        mask = mask.filter(ImageFilter.GaussianBlur(blur * UNIT))
    return mask


def vertical_gradient(top, bottom, size=SIZE):
    top_rgb = np.array(hex_rgb(top), dtype=np.float32)
    bottom_rgb = np.array(hex_rgb(bottom), dtype=np.float32)
    t = np.linspace(0.0, 1.0, size, dtype=np.float32)[:, None]
    strip = top_rgb[None, :] * (1 - t) + bottom_rgb[None, :] * t
    arr = np.repeat(strip[:, None, :], size, axis=1)
    rgba_arr = np.concatenate([arr, np.full((size, size, 1), 255, dtype=np.float32)], axis=2)
    return Image.fromarray(np.clip(rgba_arr, 0, 255).astype(np.uint8), "RGBA")


def page_gradient(left_edge, inner_edge, outer_x, inner_x, left_side=True):
    """每页横向极微渐变：靠中缝稍暗，外缘稍亮，呈现内凹的纸面弧度。"""
    outer_rgb = np.array(hex_rgb(left_edge), dtype=np.float32)
    inner_rgb = np.array(hex_rgb(inner_edge), dtype=np.float32)
    xs = np.arange(SIZE, dtype=np.float32) / UNIT
    t = (xs - outer_x) / (inner_x - outer_x)
    if not left_side:
        t = 1 - t
    t = np.clip(t, 0.0, 1.0)
    # smoothstep 让过渡更柔和，不出现硬边
    t = t * t * (3 - 2 * t)
    strip = outer_rgb[None, :] * (1 - t[:, None]) + inner_rgb[None, :] * t[:, None]
    arr = np.repeat(strip[None, :, :], SIZE, axis=0)
    rgba_arr = np.concatenate([arr, np.full((SIZE, SIZE, 1), 255, dtype=np.float32)], axis=2)
    return Image.fromarray(np.clip(rgba_arr, 0, 255).astype(np.uint8), "RGBA")


def solid_with_mask(color, alpha, mask):
    layer = Image.new("RGBA", (SIZE, SIZE), rgba(color, 0))
    solid = Image.new("RGBA", (SIZE, SIZE), rgba(color, alpha))
    layer.paste(solid, (0, 0), mask)
    return layer


def alpha_mul(layer, multiplier_mask):
    """按另一张遮罩的透明度缩放图层的 alpha（用于「只投在书页上」）。"""
    arr = np.array(layer, dtype=np.float32)
    mul = np.array(multiplier_mask, dtype=np.float32) / 255.0
    arr[:, :, 3] *= mul
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA")


def shadow_from_mask(mask, dy, blur, color, alpha, clip_mask=None):
    shifted = Image.new("L", (SIZE, SIZE), 0)
    shifted.paste(mask, (0, int(round(dy * UNIT))))
    soft = shifted.filter(ImageFilter.GaussianBlur(blur * UNIT))
    if clip_mask is not None:
        soft = Image.fromarray(
            (np.array(soft, dtype=np.float32) * np.array(clip_mask, dtype=np.float32) / 255.0)
            .clip(0, 255).astype(np.uint8), "L"
        )
    return solid_with_mask(color, alpha, soft)


def rotate_layer(layer):
    """书本与大脑作为一个整体轻微逆时针旋转。"""
    return layer.rotate(ROTATE_DEG, resample=Image.Resampling.BICUBIC, center=ROTATE_CENTER)


# ---- 几何：书封 / 书页 / 大脑 ----
COVER_PATH = chain(
    (15.0, 43.0),
    ((15.0, 42.2), (15.6, 41.8), (16.5, 41.8)),
    ((27.5, 43.0), (39.5, 47.0), (50.0, 47.0)),
    ((60.5, 47.0), (72.5, 43.0), (83.5, 41.8)),
    ((84.4, 41.8), (85.0, 42.2), (85.0, 43.0)),
    ((85.0, 50.5), (85.0, 59.0), (85.0, 65.1)),
    ((85.0, 65.9), (84.4, 66.3), (83.5, 66.3)),
    ((72.5, 65.3), (60.5, 70.2), (50.0, 70.5)),
    ((39.5, 70.2), (27.5, 65.3), (16.5, 66.3)),
    ((15.6, 66.3), (15.0, 65.9), (15.0, 65.1)),
    ((15.0, 58.5), (15.0, 50.5), (15.0, 43.0)),
)

PAGE_PATH = chain(
    (16.5, 44.3),
    ((16.5, 43.6), (17.0, 43.3), (17.8, 43.3)),
    ((28.5, 44.4), (40.0, 48.5), (50.0, 48.5)),
    ((60.0, 48.5), (71.5, 44.4), (82.2, 43.3)),
    ((83.0, 43.3), (83.5, 43.6), (83.5, 44.3)),
    ((83.5, 50.8), (83.5, 57.8), (83.5, 63.3)),
    ((83.5, 64.0), (83.0, 64.4), (82.2, 64.4)),
    ((71.5, 63.2), (60.0, 67.2), (50.0, 67.4)),
    ((40.0, 67.2), (28.5, 63.2), (17.8, 64.4)),
    ((17.0, 64.4), (16.5, 64.0), (16.5, 63.3)),
    ((16.5, 57.8), (16.5, 50.8), (16.5, 44.3)),
)

PAGE_TOP_LEFT = chain(
    (16.5, 44.3),
    ((16.5, 43.6), (17.0, 43.3), (17.8, 43.3)),
    ((28.5, 44.4), (40.0, 48.5), (50.0, 48.5)),
)
PAGE_TOP_RIGHT = chain(
    (50.0, 48.5),
    ((60.0, 48.5), (71.5, 44.4), (82.2, 43.3)),
    ((83.0, 43.3), (83.5, 43.6), (83.5, 44.3)),
)
PAGE_BOTTOM_LEFT = chain(
    (16.5, 63.3),
    ((16.5, 64.0), (17.0, 64.4), (17.8, 64.4)),
    ((28.5, 63.2), (40.0, 67.2), (50.0, 67.4)),
)
PAGE_BOTTOM_RIGHT = chain(
    (50.0, 67.4),
    ((60.0, 67.2), (71.5, 63.2), (82.2, 64.4)),
    ((83.0, 64.4), (83.5, 64.0), (83.5, 63.3)),
)
CENTER_SEAM = chain((50.0, 48.5), ((50.0, 54.8), (50.0, 61.8), (50.0, 67.4)))

BRAIN_PATH = chain(
    (50.0, 30.0),
    ((52.0, 28.6), (56.6, 28.3), (60.2, 30.4)),
    ((63.8, 32.5), (65.4, 36.4), (64.8, 40.6)),
    ((65.4, 44.6), (63.2, 49.2), (59.2, 52.5)),
    ((56.2, 54.7), (53.0, 55.2), (50.0, 55.2)),
    ((47.0, 55.2), (43.8, 54.7), (40.8, 52.5)),
    ((36.8, 49.2), (34.6, 44.6), (35.2, 40.6)),
    ((34.6, 36.4), (36.2, 32.5), (39.8, 30.4)),
    ((43.4, 28.3), (48.0, 28.6), (50.0, 30.0)),
)

# 左右各 2 条极简脑回弧线；左侧略长，左右不对称
GYRI = [
    chain((36.8, 38.4), ((38.4, 34.2), (43.6, 32.8), (47.2, 35.4)),
          ((48.8, 36.7), (49.0, 38.8), (47.8, 40.6))),
    chain((36.2, 45.2), ((38.2, 41.6), (43.4, 41.0), (46.8, 43.6)),
          ((48.2, 44.9), (48.6, 46.9), (47.4, 48.6))),
    chain((63.0, 38.2), ((61.4, 35.0), (57.4, 34.0), (54.2, 36.2)),
          ((53.0, 37.2), (52.8, 38.8), (53.6, 40.2))),
    chain((62.6, 44.8), ((60.8, 42.2), (57.2, 42.0), (54.2, 44.2)),
          ((53.0, 45.2), (52.8, 46.8), (53.6, 48.2))),
]

# 从脑回缝隙透出的暖黄光，严格裁在脑轮廓内
LIGHT_SLITS = [
    chain((38.0, 35.4), ((40.6, 32.8), (45.0, 32.8), (47.8, 35.2))),
    chain((37.4, 42.4), ((40.2, 39.8), (44.8, 39.8), (47.6, 42.4))),
    chain((62.0, 35.8), ((59.6, 33.6), (55.6, 33.6), (53.0, 35.8))),
    chain((61.8, 42.4), ((59.4, 40.2), (55.6, 40.2), (53.0, 42.4))),
]


def build_background():
    return vertical_gradient("#3a3a3a", "#333333")


def build_groove():
    """内凹圆形凹槽：上暗下亮，外缘 0.8px 细描边。"""
    cx, cy, r = 50 * UNIT, 52 * UNIT, 39.5 * UNIT
    circle = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(circle).ellipse(
        (cx - r, cy - r, cx + r, cy + r), fill=255
    )
    grad = vertical_gradient("#2e2e2e", "#383838")
    groove = Image.new("RGBA", (SIZE, SIZE), rgba("#2e2e2e", 0))
    groove.paste(grad, (0, 0), circle)

    # 极轻的内凹边缘：顶部内壁压暗，底部内壁留一丝反光，不做硬边光晕
    top_inner = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(top_inner).arc(
        (cx - r, cy - r, cx + r, cy + r), start=190, end=350,
        fill=255, width=max(1, int(round(1.6 * UNIT)))
    )
    top_inner = top_inner.filter(ImageFilter.GaussianBlur(1.1 * UNIT))
    top_inner = Image.fromarray(
        (np.array(top_inner, dtype=np.float32) * np.array(circle, dtype=np.float32) / 255.0)
        .clip(0, 255).astype(np.uint8), "L"
    )
    groove = Image.alpha_composite(groove, solid_with_mask("#1f1f1f", 28, top_inner))

    bottom_inner = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(bottom_inner).arc(
        (cx - r, cy - r, cx + r, cy + r), start=15, end=165,
        fill=255, width=max(1, int(round(0.4 * UNIT)))
    )
    bottom_inner = Image.fromarray(
        (np.array(bottom_inner, dtype=np.float32) * np.array(circle, dtype=np.float32) / 255.0)
        .clip(0, 255).astype(np.uint8), "L"
    )
    groove = Image.alpha_composite(groove, solid_with_mask("#454545", 35, bottom_inner))

    rim = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(rim).ellipse(
        (cx - r, cy - r, cx + r, cy + r),
        outline=255, width=max(1, int(round(0.8 * UNIT)))
    )
    groove = Image.alpha_composite(groove, solid_with_mask("#1f1f1f", 255, rim))
    return groove


def build_cover():
    mask = mask_from_polygon(COVER_PATH)
    layer = Image.new("RGBA", (SIZE, SIZE), rgba("#4f74ad", 0))
    layer.paste(vertical_gradient("#4f74ad", "#456a9e"), (0, 0), mask)
    outline = mask_from_stroke(COVER_PATH, 0.5, closed=True)
    layer = Image.alpha_composite(layer, solid_with_mask("#3a5580", 255, outline))
    return layer, mask


def build_pages():
    mask = mask_from_polygon(PAGE_PATH)
    left_grad = page_gradient("#e8e6e0", "#dedbd4", 16.5, 50.0, left_side=True)
    right_grad = page_gradient("#e8e6e0", "#dedbd4", 83.5, 50.0, left_side=False)
    paper = Image.new("RGBA", (SIZE, SIZE), rgba("#e8e6e0", 0))
    half = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(half).rectangle((0, 0, 50 * UNIT, SIZE), fill=255)
    paper.paste(left_grad, (0, 0), Image.fromarray(
        (np.array(half, dtype=np.float32) * np.array(mask, dtype=np.float32) / 255.0)
        .clip(0, 255).astype(np.uint8), "L"
    ))
    other_half = Image.fromarray(255 - np.array(half, dtype=np.uint8), "L")
    paper.paste(right_grad, (0, 0), Image.fromarray(
        (np.array(other_half, dtype=np.float32) * np.array(mask, dtype=np.float32) / 255.0)
        .clip(0, 255).astype(np.uint8), "L"
    ))

    # 中缝：一道极细暗线 + 一点柔和压痕
    crease_soft = mask_from_stroke(CENTER_SEAM, 1.4, blur=0.55)
    paper = Image.alpha_composite(paper, solid_with_mask("#b8b4ab", 45, crease_soft))
    crease = mask_from_stroke(CENTER_SEAM, 0.4)
    paper = Image.alpha_composite(paper, solid_with_mask("#cfcbc3", 210, crease))

    # 书页叠层：底部两道极细纸缘线，暗示厚度
    for offset, alpha in ((0.65, 115), (1.35, 70)):
        shifted = [(x, y + offset) for x, y in PAGE_BOTTOM_LEFT + PAGE_BOTTOM_RIGHT[1:]]
        line = mask_from_stroke(shifted, 0.3)
        line = Image.fromarray(
            (np.array(line, dtype=np.float32) * np.array(mask, dtype=np.float32) / 255.0)
            .clip(0, 255).astype(np.uint8), "L"
        )
        paper = Image.alpha_composite(paper, solid_with_mask("#d4d0c8", alpha, line))

    # 页缘 0.4px 极细线，顶边给一丝受光高光
    edge = mask_from_stroke(PAGE_PATH, 0.4, closed=True)
    paper = Image.alpha_composite(paper, solid_with_mask("#d4d0c8", 255, edge))
    top = mask_from_stroke(PAGE_TOP_LEFT + PAGE_TOP_RIGHT[1:], 0.35)
    paper = Image.alpha_composite(paper, solid_with_mask("#f2f0ea", 90, top))
    return paper, mask


def build_brain():
    mask = mask_from_polygon(BRAIN_PATH)
    brain = Image.new("RGBA", (SIZE, SIZE), rgba("#4a4a4a", 0))
    brain.paste(vertical_gradient("#4a4a4a", "#3d3d3d"), (0, 0), mask)

    # 缝隙暖黄光：先画柔和的窄带，再严格裁在脑轮廓内，不外溢成光球
    for path in LIGHT_SLITS:
        glow = mask_from_stroke(path, 2.3, blur=0.6)
        glow = Image.fromarray(
            (np.array(glow, dtype=np.float32) * np.array(mask, dtype=np.float32) / 255.0)
            .clip(0, 255).astype(np.uint8), "L"
        )
        brain = Image.alpha_composite(brain, solid_with_mask("#f5e6c8", 90, glow))

    # 脑回弧线 0.5px，比轮廓暗半档
    for path in GYRI:
        line = mask_from_stroke(path, 0.5)
        brain = Image.alpha_composite(brain, solid_with_mask("#d8d2c6", 255, line))

    # 轮廓 0.6px 暖灰白
    outline = mask_from_stroke(BRAIN_PATH, 0.6, closed=True)
    brain = Image.alpha_composite(brain, solid_with_mask("#e8e2d6", 255, outline))
    return brain, mask


def render():
    canvas = build_background()
    canvas = Image.alpha_composite(canvas, build_groove())

    cover, cover_mask = build_cover()
    pages, page_mask = build_pages()
    brain, brain_mask = build_brain()

    cover_rot = rotate_layer(cover)
    cover_mask_rot = rotate_layer(cover_mask)
    pages_rot = rotate_layer(pages)
    page_mask_rot = rotate_layer(page_mask)
    brain_rot = rotate_layer(brain)
    brain_mask_rot = rotate_layer(brain_mask)

    # 书本短投影：向下 2px、模糊 3px、#1a1a1a 30%
    book_shadow = shadow_from_mask(cover_mask_rot, 2.0, 3.0, "#1a1a1a", 76)
    canvas = Image.alpha_composite(canvas, book_shadow)
    canvas = Image.alpha_composite(canvas, cover_rot)
    canvas = Image.alpha_composite(canvas, pages_rot)

    # 大脑短投影：取「露出书页之上」的轮廓向下 1.5px、模糊 2px、25% 不透明度，
    # 只落在书页上，形成贴着页缘的短接触影，而不是一大块脑形暗斑
    inv_page = Image.fromarray(255 - np.array(page_mask_rot, dtype=np.uint8), "L")
    visible_brain_mask = Image.fromarray(
        (np.array(brain_mask_rot, dtype=np.float32) * np.array(inv_page, dtype=np.float32) / 255.0)
        .clip(0, 255).astype(np.uint8), "L"
    )
    brain_shadow = shadow_from_mask(
        visible_brain_mask, 1.5, 2.0, "#1a1a1a", 64, clip_mask=page_mask_rot
    )
    canvas = Image.alpha_composite(canvas, brain_shadow)

    # 大脑下缘被书页遮住：用「非书页区域」裁掉脑的下四分之一，
    # 让书页压在大脑前面，而不是把大脑浮贴在书上
    brain_visible = alpha_mul(brain_rot, inv_page)
    canvas = Image.alpha_composite(canvas, brain_visible)
    return canvas


def main():
    big = render()
    icon = big.resize((BASE, BASE), Image.Resampling.LANCZOS)
    os.makedirs(os.path.dirname(OUT_FILE), exist_ok=True)
    icon.save(OUT_FILE, "PNG")

    os.makedirs(os.path.dirname(PREVIEW_FILE), exist_ok=True)
    preview = big.resize((PREVIEW, PREVIEW), Image.Resampling.LANCZOS)
    preview.save(PREVIEW_FILE, "PNG")
    print(f"favicon.png {BASE} → {os.path.relpath(OUT_FILE, ROOT)}")
    print(f"app-icon-preview.png {PREVIEW} → {os.path.relpath(PREVIEW_FILE, ROOT)}")


if __name__ == "__main__":
    main()
