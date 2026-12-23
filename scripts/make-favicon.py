"""生成「文集工作台」应用图标（`src/web/favicon.png`）。

Smartisan OS 轻拟物取向：
- 靠材质与光影建立实体感，而不是靠一圈细线勾出符号：
  纸张有层叠的书口、纤维微粒与中缝压痕；蓝布面书封有斜切高光与柔边；
  大脑是一块哑光灰泥般的浮雕，脑回是浅浅的刻痕，暖光从刻痕缝里渗出；
  书本与大脑都坐在内凹圆槽里，阴影短、柔、贴着接触面。
- 保留深灰、低饱和蓝、暖灰白与一抹暖黄的克制配色；
  书本整体逆时针 2.5°，大脑仍从书页中缝后方长出、下缘被书页遮住约 1/4。

所有坐标以 100×100 逻辑画布书写，10× 超采样渲染后缩到 96×96；
噪点与渐变让 0.4–0.8px 级的边缘在高分屏和页签尺寸下都自然。

用法：
    python scripts/make-favicon.py
产物：
    src/web/favicon.png                    构建时拷到 dist/web/，由 index.html 引用
    assets/app-icon-preview.png            512×512 品牌预览
"""
import math
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_FILE = os.path.join(ROOT, "src", "web", "favicon.png")
PREVIEW_FILE = os.path.join(ROOT, "assets", "app-icon-preview.png")

BASE = 96
PREVIEW = 512
SUPERSAMPLE = 10
UNIT = SUPERSAMPLE
SIZE = 100 * UNIT
ROTATE_DEG = 2.5
ROTATE_CENTER = (50 * UNIT, 54 * UNIT)

# 方向光：从左上前方来
LIGHT = np.array([-0.52, -0.52, 0.68], dtype=np.float32)
LIGHT /= np.linalg.norm(LIGHT)

GRID_X = np.arange(SIZE, dtype=np.float32) / UNIT
GRID_Y = np.arange(SIZE, dtype=np.float32) / UNIT
X, Y = np.meshgrid(GRID_X, GRID_Y)
RNG = np.random.default_rng(20261223)


def hex_rgb(value):
    value = value.lstrip("#")
    return np.array([int(value[i:i + 2], 16) for i in (0, 2, 4)], dtype=np.float32)


def rgba(value, alpha=255):
    return tuple(int(round(c)) for c in hex_rgb(value)) + (int(round(alpha)),)


def smoothstep(t):
    t = np.clip(t, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def grain(amplitude, seed_offset=0):
    """确定性细颗粒，给纸面/布面/灰泥一点哑光手感，避免塑料感与色带。"""
    rng = np.random.default_rng(20261223 + seed_offset)
    return rng.normal(0.0, amplitude, (SIZE, SIZE, 1)).astype(np.float32)


def to_rgba(rgb, alpha_mask):
    arr = np.concatenate(
        [np.clip(rgb, 0, 255), np.clip(alpha_mask[:, :, None], 0, 255)], axis=2
    )
    return Image.fromarray(arr.astype(np.uint8), "RGBA")


def cubic(p0, p1, p2, p3, steps=48):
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
    points = [start]
    current = start
    for c1, c2, end in curves:
        segment = cubic(current, c1, c2, end, steps)
        points.extend(segment[1:])
        current = end
    return points


def offset_path(points, dx=0.0, dy=0.0):
    return [(x + dx, y + dy) for x, y in points]


def to_px(points):
    return [(x * UNIT, y * UNIT) for x, y in points]


def mask_from_polygon(points, blur=0.0):
    mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(mask).polygon(to_px(points), fill=255)
    if blur:
        mask = mask.filter(ImageFilter.GaussianBlur(blur * UNIT))
    return mask


def mask_from_stroke(points, width, closed=False, blur=0.0, offset=(0.0, 0.0)):
    mask = Image.new("L", (SIZE, SIZE), 0)
    draw = ImageDraw.Draw(mask)
    line = to_px(offset_path(points, offset[0], offset[1]))
    if closed:
        line = line + [line[0]]
    draw.line(line, fill=255, width=max(1, int(round(width * UNIT))), joint="curve")
    if blur:
        mask = mask.filter(ImageFilter.GaussianBlur(blur * UNIT))
    return mask


def np_mask(image):
    return np.array(image, dtype=np.float32) / 255.0


def solid_layer(color, alpha, mask):
    rgb = np.broadcast_to(hex_rgb(color), (SIZE, SIZE, 3)).copy()
    return to_rgba(rgb, np_mask(mask) * alpha)


def shadow_from_mask(mask, dy, blur, color="#1a1a1a", alpha=76, clip_mask=None):
    shifted = Image.new("L", (SIZE, SIZE), 0)
    shifted.paste(mask, (0, int(round(dy * UNIT))))
    soft = shifted.filter(ImageFilter.GaussianBlur(blur * UNIT))
    a = np_mask(soft)
    if clip_mask is not None:
        a *= np_mask(clip_mask)
    return solid_layer(color, alpha, Image.fromarray((a * 255).astype(np.uint8), "L"))


def rotate_layer(layer):
    return layer.rotate(ROTATE_DEG, resample=Image.Resampling.BICUBIC, center=ROTATE_CENTER)


def vertical_gradient(top, bottom):
    t = np.linspace(0.0, 1.0, SIZE, dtype=np.float32)[:, None, None]
    strip = hex_rgb(top)[None, None, :] * (1 - t) + hex_rgb(bottom)[None, None, :] * t
    return np.broadcast_to(strip, (SIZE, SIZE, 3)).copy()


# ---- 几何：书封、叠页、大脑 ----
COVER_PATH = chain(
    (14.0, 43.2),
    ((14.0, 42.2), (14.8, 41.7), (15.8, 41.7)),
    ((27.0, 43.0), (39.5, 47.0), (50.0, 47.0)),
    ((60.5, 47.0), (73.0, 43.0), (84.2, 41.7)),
    ((85.2, 41.7), (86.0, 42.2), (86.0, 43.2)),
    ((86.0, 50.5), (86.0, 59.5), (86.0, 65.6)),
    ((86.0, 66.5), (85.2, 67.0), (84.2, 67.0)),
    ((73.0, 66.1), (60.5, 71.0), (50.0, 71.2)),
    ((39.5, 71.0), (27.0, 66.1), (15.8, 67.0)),
    ((14.8, 67.0), (14.0, 66.5), (14.0, 65.6)),
    ((14.0, 58.5), (14.0, 50.5), (14.0, 43.2)),
)

PAGE_PATH = chain(
    (15.8, 44.3),
    ((15.8, 43.6), (16.3, 43.2), (17.1, 43.2)),
    ((28.5, 44.4), (40.0, 48.5), (50.0, 48.5)),
    ((60.0, 48.5), (71.5, 44.4), (82.9, 43.2)),
    ((83.7, 43.2), (84.2, 43.6), (84.2, 44.3)),
    ((84.2, 50.8), (84.2, 57.8), (84.2, 63.3)),
    ((84.2, 64.0), (83.7, 64.4), (82.9, 64.4)),
    ((71.5, 63.2), (60.0, 67.2), (50.0, 67.4)),
    ((40.0, 67.2), (28.5, 63.2), (17.1, 64.4)),
    ((16.3, 64.4), (15.8, 64.0), (15.8, 63.3)),
    ((15.8, 57.8), (15.8, 50.8), (15.8, 44.3)),
)

PAGE_TOP = chain(
    (15.8, 44.3),
    ((15.8, 43.6), (16.3, 43.2), (17.1, 43.2)),
    ((28.5, 44.4), (40.0, 48.5), (50.0, 48.5)),
    ((60.0, 48.5), (71.5, 44.4), (82.9, 43.2)),
    ((83.7, 43.2), (84.2, 43.6), (84.2, 44.3)),
)
PAGE_BOTTOM = chain(
    (15.8, 63.3),
    ((15.8, 64.0), (16.3, 64.4), (17.1, 64.4)),
    ((28.5, 63.2), (40.0, 67.2), (50.0, 67.4)),
    ((60.0, 67.2), (71.5, 63.2), (82.9, 64.4)),
    ((83.7, 64.4), (84.2, 64.0), (84.2, 63.3)),
)
CENTER_SEAM = chain((50.0, 48.5), ((50.0, 54.8), (50.0, 61.8), (50.0, 67.4)))

BRAIN_PATH = chain(
    (50.0, 30.3),
    ((52.2, 28.7), (56.8, 28.2), (60.4, 30.6)),
    ((64.0, 32.8), (65.5, 36.6), (64.8, 40.8)),
    ((65.4, 44.9), (63.0, 49.4), (59.0, 52.7)),
    ((56.0, 54.9), (53.0, 55.4), (50.0, 55.4)),
    ((46.8, 55.4), (43.6, 54.8), (40.6, 52.6)),
    ((36.4, 49.2), (34.3, 44.6), (35.0, 40.4)),
    ((34.4, 36.2), (36.0, 32.4), (39.6, 30.4)),
    ((43.2, 28.2), (47.8, 28.8), (50.0, 30.3)),
)

# 左右各 2 条极简脑回：走向刻意错开，左侧更长，避免排成「四只括号」的笑脸
GYRI = [
    # 左上：从外侧斜向上扫向中缝，再轻轻折下
    chain((36.2, 40.2), ((37.0, 35.0), (42.4, 32.2), (47.0, 34.6)),
          ((48.8, 35.6), (48.6, 38.0), (47.2, 39.4))),
    # 左下：更长，几乎横贯左半球，尾端上挑
    chain((35.6, 46.8), ((38.0, 42.2), (43.8, 40.2), (47.6, 42.6)),
          ((49.0, 43.7), (48.6, 46.0), (46.8, 47.4))),
    # 右上：短弧，开口朝外，位置偏高
    chain((53.4, 35.6), ((55.0, 33.2), (58.8, 33.6), (61.0, 35.8))),
    # 右下：更短的小钩，贴近中缝，不与左侧对称
    chain((54.2, 44.8), ((55.2, 42.4), (57.6, 42.2), (59.0, 43.8)),
          ((59.8, 44.8), (59.6, 46.2), (58.6, 47.0))),
]

LIGHT_SLITS = [
    chain((37.8, 36.2), ((40.0, 32.4), (45.0, 31.2), (48.2, 33.8))),
    chain((37.2, 43.2), ((40.0, 39.2), (45.4, 38.2), (49.0, 41.0))),
    chain((53.6, 33.8), ((56.4, 31.6), (60.0, 32.0), (62.0, 34.4))),
    chain((54.2, 42.6), ((56.2, 40.6), (58.8, 40.8), (60.2, 42.6))),
]


# ---- 背景与内凹圆槽 ----
def build_background():
    rgb = vertical_gradient("#3a3a3a", "#333333")
    # 极轻的四角压暗，把视线收进圆槽
    r = np.sqrt(((X - 50) / 70) ** 2 + ((Y - 50) / 70) ** 2)
    rgb *= (1.0 - 0.035 * smoothstep(r - 0.35))[:, :, None]
    rgb += grain(1.2, 1)
    return to_rgba(rgb, np.ones((SIZE, SIZE), dtype=np.float32) * 255)


def build_groove():
    cx, cy, radius = 50.0, 52.0, 41.0
    dx, dy = (X - cx) / radius, (Y - cy) / radius
    r2 = dx * dx + dy * dy
    inside = np.clip((1.0 - r2) * radius * 4.0, 0.0, 1.0)  # 抗锯齿圆形遮罩

    # 内凹球面：法线朝向圆心，左上背光、右下受光
    nz = np.sqrt(np.clip(1.0 - np.minimum(r2, 1.0), 0.0, 1.0))
    nx, ny = -dx, -dy
    diffuse = np.clip(nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2], 0.0, 1.0)
    # 边缘环境遮蔽：越靠槽壁越暗，形成「凹」的纵深
    ao = 1.0 - 0.16 * smoothstep((np.sqrt(np.minimum(r2, 1.0)) - 0.68) / 0.32)
    tone = np.clip(0.08 + 0.92 * diffuse, 0.0, 1.0) * ao
    rgb = hex_rgb("#2b2b2b")[None, None, :] * (1 - tone[:, :, None]) + \
        hex_rgb("#3c3c3c")[None, None, :] * tone[:, :, None]
    rgb += grain(1.3, 2)
    layer = to_rgba(rgb, inside * 255)

    # 真实的内壁阴影与受光环：用偏移圆环模糊后裁在槽内，而不是画一圈线
    circle = mask_from_polygon(
        [(cx + radius * math.cos(a * math.pi / 180),
          cy + radius * math.sin(a * math.pi / 180)) for a in range(0, 361, 3)]
    )
    inner_shadow = Image.new("L", (SIZE, SIZE), 0)
    d = ImageDraw.Draw(inner_shadow)
    d.ellipse((cx - radius * UNIT, cy - radius * UNIT,
               cx + radius * UNIT, cy + radius * UNIT),
              outline=255, width=int(round(3.0 * UNIT)))
    inner_shadow = inner_shadow.filter(ImageFilter.GaussianBlur(2.8 * UNIT))
    inner_shadow = Image.fromarray(
        (np_mask(inner_shadow) * np_mask(circle) *
         np.clip(0.65 - 0.55 * dx - 0.55 * dy, 0, 1) * 255).astype(np.uint8), "L"
    )
    layer = Image.alpha_composite(layer, solid_layer("#161616", 95, inner_shadow))

    inner_light = Image.fromarray(
        (np_mask(inner_shadow) * np.clip(0.55 + 0.55 * dx + 0.55 * dy, 0, 1) * 255).astype(np.uint8), "L"
    )
    layer = Image.alpha_composite(layer, solid_layer("#4c4c4c", 34, inner_light))

    # 槽口外缘：0.8px 深灰描边 + 左上唇线一丝受光
    rim = mask_from_stroke(
        [(cx + radius * math.cos(a * math.pi / 180),
          cy + radius * math.sin(a * math.pi / 180))
         for a in range(0, 361, 2)], 0.8, closed=True
    )
    rim_a = np_mask(rim)
    lip = np.clip(0.45 - 0.55 * dx - 0.55 * dy, 0.0, 1.0)
    layer = Image.alpha_composite(layer, solid_layer("#1f1f1f", 255, rim))
    top_lip = Image.fromarray((rim_a * np.clip(lip, 0, 1) * 255).astype(np.uint8), "L")
    layer = Image.alpha_composite(layer, solid_layer("#4e4e4e", 85, top_lip))
    return layer


# ---- 蓝布面书封 ----
def build_cover():
    mask = mask_from_polygon(COVER_PATH)
    # 布面斜向光照 + 极微竖向渐变
    shade = 0.91 + 0.14 * np.clip(0.5 - 0.018 * (X - 50) - 0.022 * (Y - 55), 0, 1)
    rgb = vertical_gradient("#4f74ad", "#456a9e") * shade[:, :, None]
    rgb += grain(2.2, 3)
    layer = to_rgba(rgb, np_mask(mask) * 255)

    # 书封斜切高光（左上）与暗边（右下），替代生硬的矢量描边
    edge = mask_from_stroke(COVER_PATH, 0.5, closed=True)
    edge_a = np_mask(edge)
    lit = np.clip(0.5 - 0.025 * (X - 50) - 0.03 * (Y - 55), 0, 1)
    dark = np.clip(0.5 + 0.025 * (X - 50) + 0.03 * (Y - 55), 0, 1)
    layer = Image.alpha_composite(
        layer, solid_layer("#7a9bcf", 150, Image.fromarray((edge_a * lit * 255).astype(np.uint8), "L"))
    )
    layer = Image.alpha_composite(
        layer, solid_layer("#2e4870", 185, Image.fromarray((edge_a * dark * 255).astype(np.uint8), "L"))
    )

    # 中缝下方的装订压痕
    hinge = mask_from_stroke([(50.0, 68.4), (50.0, 71.2)], 2.0, blur=0.9)
    layer = Image.alpha_composite(layer, solid_layer("#2a4369", 55, hinge))
    ridge = mask_from_stroke([(49.2, 68.4), (49.2, 71.2)], 0.5, blur=0.3)
    layer = Image.alpha_composite(layer, solid_layer("#7496c9", 65, ridge))
    return layer, mask


# ---- 层叠书页 ----
def paper_surface(offset_y, seed, tint=1.0):
    """带纸纤维微粒、弧度明暗与中缝遮蔽的单张纸面。"""
    path = offset_path(PAGE_PATH, dy=offset_y)
    mask = mask_from_polygon(path)
    u = np.abs(X - 50.0) / 34.2
    top_y = 48.5 - 5.3 * np.clip(u, 0, 1) ** 2
    bottom_y = 67.4 - 3.0 * np.clip(u, 0, 1) ** 2

    # 纸页从中缝向两侧微微扬起：外侧受光，中缝内凹压暗
    t_gutter = 1.0 - smoothstep(np.abs(X - 50.0) / 16.0)
    shade = 1.0 - 0.072 * t_gutter
    # 顶缘与外上侧一道柔和受光
    shade += 0.022 * np.exp(-((Y - top_y) / 2.8) ** 2) * (1 - 0.45 * t_gutter)
    # 底缘靠书口的环境遮蔽
    shade -= 0.018 * np.exp(-((bottom_y - Y) / 2.4) ** 2)
    # 左上方向的整体柔光
    shade += 0.014 * np.clip(0.5 - 0.02 * (X - 50) - 0.02 * (Y - 55), 0, 1)
    # 低频暖斑，让纸像旧纸而不是纯色塑料
    mottling = Image.fromarray(
        (RNG.random((25, 25)) * 255).astype(np.uint8), "L"
    ).resize((SIZE, SIZE), Image.Resampling.BICUBIC).filter(ImageFilter.GaussianBlur(8 * UNIT))
    shade += (np_mask(mottling) - 0.5) * 0.022

    rgb = hex_rgb("#e8e6e0")[None, None, :] * (shade * tint)[:, :, None]
    rgb += grain(2.4, seed)
    return to_rgba(rgb, np_mask(mask) * 255), mask


def build_pages():
    # 自下而上叠 9 张纸，每张微微下错，露出真实可数的书口
    sheets = [
        (3.20, 0.895, 11),
        (2.80, 0.908, 12),
        (2.40, 0.920, 13),
        (2.00, 0.934, 14),
        (1.60, 0.948, 15),
        (1.20, 0.962, 16),
        (0.80, 0.975, 17),
        (0.40, 0.988, 18),
        (0.00, 1.000, 19),
    ]
    result = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    top_mask = None
    for dy, tint, seed in sheets:
        sheet, mask = paper_surface(dy, seed, tint)
        # 上一张纸向这一张投一条极短的书口阴影
        if top_mask is not None:
            result = Image.alpha_composite(
                result, shadow_from_mask(top_mask, 0.25, 0.35, "#8f8a80", 68, clip_mask=mask)
            )
        result = Image.alpha_composite(result, sheet)
        top_mask = mask

    # 中缝：柔和的凹槽遮蔽 + 一道几乎看不见的折痕
    crease = mask_from_stroke(CENTER_SEAM, 2.4, blur=0.9)
    result = Image.alpha_composite(result, solid_layer("#aea9a0", 72, crease))
    crease_fine = mask_from_stroke(CENTER_SEAM, 0.35)
    result = Image.alpha_composite(result, solid_layer("#c4c0b7", 120, crease_fine))

    # 顶缘细纸边与内侧微高光，让书页压在大脑前面时有一条真实的受光边
    top_edge = mask_from_stroke(PAGE_TOP, 0.4)
    result = Image.alpha_composite(result, solid_layer("#cbc7be", 130, top_edge))
    top_lip = mask_from_stroke(offset_path(PAGE_TOP, dy=0.35), 0.35)
    result = Image.alpha_composite(result, solid_layer("#f4f2ec", 115, top_lip))
    return result, top_mask


# ---- 半嵌的哑光大脑 ----
def build_brain():
    mask = mask_from_polygon(BRAIN_PATH)
    m = np_mask(mask)

    # 双半球圆顶的高度场与法线，给哑光灰泥般的体积感
    cx, cy, rx, ry = 50.0, 41.5, 15.2, 13.4
    dx, dy = (X - cx) / rx, (Y - cy) / ry
    r2 = dx * dx + dy * dy
    nz = np.sqrt(np.clip(1.0 - np.minimum(r2, 1.0), 0.0, 1.0))
    # 左右半球各自再微隆一点，避免一个光滑蛋壳
    lobe_l = np.exp(-(((X - 44.2) / 7.5) ** 2 + ((Y - 38.0) / 8.0) ** 2))
    lobe_r = np.exp(-(((X - 55.8) / 7.5) ** 2 + ((Y - 38.0) / 8.0) ** 2))
    nx = -dx + 0.18 * ((X - 44.2) / 7.5) * lobe_l + 0.18 * ((X - 55.8) / 7.5) * lobe_r
    ny = -dy + 0.18 * ((Y - 38.0) / 8.0) * (lobe_l + lobe_r)
    n = np.stack([nx, ny, nz + 0.35], axis=2)
    n /= np.linalg.norm(n, axis=2, keepdims=True) + 1e-6
    diffuse = np.clip(np.sum(n * LIGHT[None, None, :], axis=2), 0.0, 1.0)

    base = vertical_gradient("#4a4a4a", "#3d3d3d")
    shade = 0.56 + 0.76 * diffuse
    rgb = base * shade[:, :, None]
    # 靠近书页下缘的接触遮蔽
    rgb *= (1.0 - 0.18 * smoothstep((Y - 43.0) / 8.0))[:, :, None]
    rgb += grain(1.8, 21)
    brain = to_rgba(rgb, m * 255)

    # 左上半球一块柔和的哑光受光，给体积感而不画高光球
    sheen = np.exp(-(((X - 43.5) / 7.0) ** 2 + ((Y - 34.5) / 5.5) ** 2))
    brain = Image.alpha_composite(
        brain, solid_layer("#686868", 42, Image.fromarray((sheen * m * 255).astype(np.uint8), "L"))
    )

    # 中央纵裂的柔和压痕，把左右两半球分开而不画硬线
    fissure = mask_from_stroke([(50.0, 30.3), (50.0, 36.5)], 1.1, blur=0.6)
    brain = Image.alpha_composite(
        brain, solid_layer("#222222", 65, Image.fromarray((np_mask(fissure) * m * 255).astype(np.uint8), "L"))
    )

    # 脑回刻痕：暖光从缝里渗出 → 柔和暗槽 → 极淡上唇反光
    for path in LIGHT_SLITS:
        glow = mask_from_stroke(path, 1.7, blur=0.7)
        glow = Image.fromarray((np_mask(glow) * m * 255).astype(np.uint8), "L")
        brain = Image.alpha_composite(brain, solid_layer("#f5e6c8", 84, glow))
    for path in GYRI:
        groove = mask_from_stroke(path, 1.25, blur=0.55)
        groove = Image.fromarray((np_mask(groove) * m * 255).astype(np.uint8), "L")
        brain = Image.alpha_composite(brain, solid_layer("#1e1e1e", 145, groove))
    for path in GYRI:
        lip = mask_from_stroke(path, 0.38, offset=(-0.14, -0.18))
        lip = Image.fromarray((np_mask(lip) * m * 255).astype(np.uint8), "L")
        brain = Image.alpha_composite(brain, solid_layer("#d8d2c6", 52, lip))

    # 轮廓不画均匀白圈：只保留左上受光的一道细 rim light，右下自然沉进暗部
    rim = mask_from_stroke(BRAIN_PATH, 0.6, closed=True)
    lit = np.clip(0.55 - 0.026 * (X - 50) - 0.032 * (Y - 41.5), 0.0, 1.0)
    dark = np.clip(0.45 + 0.026 * (X - 50) + 0.032 * (Y - 41.5), 0.0, 1.0)
    brain = Image.alpha_composite(
        brain, solid_layer("#e8e2d6", 140, Image.fromarray((np_mask(rim) * lit * 255).astype(np.uint8), "L"))
    )
    brain = Image.alpha_composite(
        brain, solid_layer("#1c1c1c", 115, Image.fromarray((np_mask(rim) * dark * 255).astype(np.uint8), "L"))
    )
    return brain, mask


def main():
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

    # 书本短投影：向下 2px、模糊 3px、#1a1a1a 30%；再加一层贴边接触影
    canvas = Image.alpha_composite(canvas, shadow_from_mask(cover_mask_rot, 2.3, 3.4, "#1a1a1a", 78))
    canvas = Image.alpha_composite(canvas, shadow_from_mask(cover_mask_rot, 0.7, 1.1, "#1a1a1a", 42))
    canvas = Image.alpha_composite(canvas, cover_rot)
    canvas = Image.alpha_composite(canvas, pages_rot)

    # 只取露出书页之上的大脑轮廓作投影源，形成贴着书口的短接触影
    inv_page = Image.fromarray(((1.0 - np_mask(page_mask_rot)) * 255).astype(np.uint8), "L")
    visible_brain = Image.fromarray((np_mask(brain_mask_rot) * np_mask(inv_page) * 255).astype(np.uint8), "L")
    canvas = Image.alpha_composite(
        canvas, shadow_from_mask(visible_brain, 1.5, 2.0, "#1a1a1a", 60, clip_mask=page_mask_rot)
    )
    canvas = Image.alpha_composite(
        canvas, shadow_from_mask(visible_brain, 0.4, 0.7, "#1a1a1a", 40, clip_mask=page_mask_rot)
    )

    # 书页压在大脑前面，遮掉下缘约 1/4
    brain_visible = brain_rot.copy()
    arr = np.array(brain_visible, dtype=np.float32)
    arr[:, :, 3] *= np_mask(inv_page)
    brain_visible = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGBA")
    canvas = Image.alpha_composite(canvas, brain_visible)

    icon = canvas.resize((BASE, BASE), Image.Resampling.LANCZOS)
    os.makedirs(os.path.dirname(OUT_FILE), exist_ok=True)
    icon.save(OUT_FILE, "PNG")

    os.makedirs(os.path.dirname(PREVIEW_FILE), exist_ok=True)
    canvas.resize((PREVIEW, PREVIEW), Image.Resampling.LANCZOS).save(PREVIEW_FILE, "PNG")
    print(f"favicon.png {BASE} → {os.path.relpath(OUT_FILE, ROOT)}")
    print(f"app-icon-preview.png {PREVIEW} → {os.path.relpath(PREVIEW_FILE, ROOT)}")


if __name__ == "__main__":
    main()
