"""封面合成层。

规格（严格按需求）：
- 画布 48:69 -> 1200 x 1725（比例 x25）
- 头像顶部对齐、宽度撑满、高度按原比例自适应（绝不拉伸）
- 头像下方不足部分用"头像底部的颜色"填充
- 在填充区叠上标题（自动折行、按底色明暗自动选深/浅字）
"""
import io
import logging
import os
from collections import Counter

from PIL import Image, ImageDraw, ImageFont

logger = logging.getLogger(__name__)

WIDTH, HEIGHT = 1200, 1725          # 48:69
RATIO = (48, 69)
BAND_RATIO = 0.06                   # 取头像底部 6% 高度做取样
FEATHER = 10                        # 交界羽化像素
MAX_AVATAR_HEIGHT_RATIO = 0.80      # 竖长头像的高度上限

FONT_CANDIDATES_BOLD = ["msyhbd.ttc", "msyh.ttc", "simhei.ttf", "Deng.ttf", "simsun.ttc"]
FONT_CANDIDATES = ["msyh.ttc", "msyhbd.ttc", "Deng.ttf", "simhei.ttf", "simsun.ttc"]

PALETTE = [
    (36, 62, 90), (62, 78, 110), (86, 60, 52), (44, 78, 70),
    (74, 58, 84), (96, 74, 44), (40, 56, 74), (70, 50, 44),
]


# ---------------------------------------------------------------- 字体
def _font_dir():
    return os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts")


def find_font_path(bold=False):
    names = FONT_CANDIDATES_BOLD if bold else FONT_CANDIDATES
    for name in names:
        path = os.path.join(_font_dir(), name)
        if os.path.isfile(path):
            return path
    return None


def load_font(size, bold=False):
    path = find_font_path(bold)
    if path:
        try:
            return ImageFont.truetype(path, size, index=0)
        except OSError:
            pass
    logger.warning("未找到中文字体，封面文字可能显示为方块")
    return ImageFont.load_default()


# ---------------------------------------------------------------- 颜色
def sample_bottom_color(image, band_ratio=BAND_RATIO):
    """"头像下面的颜色"：底部横条里各通道的中位数，抗噪且不发灰。"""
    w, h = image.size
    band_h = max(1, int(h * band_ratio))
    box = (0, h - band_h, w, h)
    band = image.crop(box)
    pixels = list(band.getdata())
    if not pixels:
        return (60, 60, 60)
    channels = list(zip(*pixels))
    return tuple(int(sorted(ch)[len(ch) // 2]) for ch in channels[:3])


def mix(color_a, color_b, ratio):
    """ratio=0 返回 a，1 返回 b。"""
    return tuple(int(round(a * (1 - ratio) + b * ratio)) for a, b in zip(color_a, color_b))


def luminance(color):
    r, g, b = color[:3]
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255.0


def readable_text_color(background):
    return (26, 26, 26) if luminance(background) > 0.62 else (247, 247, 247)


def palette_for(text):
    return PALETTE[sum(text.encode("utf-8")) % len(PALETTE)]


# ---------------------------------------------------------------- 排版
def wrap_text(text, font, max_width, draw):
    lines, current = [], ""
    for char in text:
        trial = current + char
        if draw.textlength(trial, font=font) <= max_width or not current:
            current = trial
        else:
            lines.append(current)
            current = char
    if current:
        lines.append(current)
    return lines or [""]


def wrap_paragraphs(text, font, max_width, draw):
    """按显式换行分段，每段再按宽度折行（副标题两行靠这个分段）。"""
    lines = []
    for paragraph in (text or "").split("\n"):
        if paragraph.strip():
            lines.extend(wrap_text(paragraph, font, max_width, draw))
        else:
            lines.append("")
    return lines


def _open_image(data):
    image = Image.open(io.BytesIO(data) if isinstance(data, (bytes, bytearray)) else data)
    image.load()
    if image.mode in ("RGBA", "LA") or (image.mode == "P" and "transparency" in image.info):
        image = image.convert("RGBA")
        canvas = Image.new("RGB", image.size, (255, 255, 255))
        canvas.paste(image, mask=image.split()[-1])
        return canvas
    return image.convert("RGB")


# ---------------------------------------------------------------- 主函数
def compose_cover(avatar, title, subtitle="", out_path=None, size=(WIDTH, HEIGHT),
                  fill_mode="solid", author_line=""):
    """合成封面，返回校验信息字典。

    avatar: bytes / 图片路径 / PIL.Image / None
    """
    width, height = size
    canvas = Image.new("RGB", (width, height), (245, 245, 245))
    draw = ImageDraw.Draw(canvas)
    title = (title or "").strip() or "雪球文集"
    subtitle = (subtitle or "").strip()

    avatar_image = None
    if avatar is not None:
        try:
            avatar_image = _open_image(avatar)
        except Exception as exc:
            logger.warning(f"头像读取失败，改为纯色封面: {exc}")

    info = {
        "size": (width, height),
        "ratio": "48:69",
        "fill_mode": fill_mode,
        "avatar_box": None,
        "fill_rgb": None,
        "text_rgb": None,
        "title_lines": [],
        "mode": "color-card",
    }

    if avatar_image is None:
        # 无头像：整张纯色卡 + 标题竖排居中
        fill = palette_for(title)
        canvas.paste(Image.new("RGB", (width, height), fill), (0, 0))
        draw = ImageDraw.Draw(canvas)
        text_color = readable_text_color(fill)
        _draw_title_block(draw, width, height, title, subtitle, text_color,
                          area_top=0, area_bottom=height, info=info, max_width_ratio=0.82)
        info.update({"fill_rgb": fill, "text_rgb": text_color})
    else:
        # 1. 等比缩放到满宽
        src_w, src_h = avatar_image.size
        new_w = width
        new_h = max(1, int(round(src_h * width / float(src_w))))
        capped = False
        if new_h > int(height * MAX_AVATAR_HEIGHT_RATIO):
            new_h = int(height * MAX_AVATAR_HEIGHT_RATIO)
            new_w = max(1, int(round(src_w * new_h / float(src_h))))
            capped = True
        scaled = avatar_image.resize((new_w, new_h), Image.LANCZOS)

        # 2. 取"头像下面的颜色"
        fill = sample_bottom_color(scaled)

        # 3. 铺底色（填充区），可选渐变
        if fill_mode == "gradient":
            bottom = mix(fill, (0, 0, 0), 0.10) if luminance(fill) > 0.5 else mix(fill, (255, 255, 255), 0.10)
            fill_layer = Image.new("RGB", (width, height))
            fdraw = ImageDraw.Draw(fill_layer)
            for y in range(height):
                fdraw.line([(0, y), (width, y)], fill=fill)
            grad = Image.new("RGB", (width, height))
            gdraw = ImageDraw.Draw(grad)
            for y in range(height):
                ratio = min(1.0, max(0.0, (y - new_h) / max(1, height - new_h)))
                gdraw.line([(0, y), (width, y)], fill=mix(fill, bottom, ratio))
            canvas.paste(grad, (0, 0))
        else:
            canvas.paste(Image.new("RGB", (width, height), fill), (0, 0))

        # 4. 贴头像（顶部对齐，水平方向：满宽则 x=0，封顶则居中）
        x_offset = (width - new_w) // 2
        canvas.paste(scaled, (x_offset, 0))

        # 5. 交界羽化，避免硬接缝
        if new_h < height:
            for i in range(FEATHER):
                y = new_h - FEATHER + i
                if y < 0:
                    continue
                a = (i + 1) / float(FEATHER)
                row = canvas.crop((x_offset, y, x_offset + new_w, y + 1))
                blended = Image.blend(row, Image.new("RGB", row.size, fill), min(0.85, a))
                canvas.paste(blended, (x_offset, y))

        draw = ImageDraw.Draw(canvas)
        text_color = readable_text_color(fill)
        fill_top = new_h

        _draw_title_block(draw, width, height, title, subtitle, text_color,
                          area_top=fill_top, area_bottom=height, info=info,
                          max_width_ratio=0.86, canvas=canvas)

        info.update({
            "fill_rgb": fill,
            "text_rgb": text_color,
            "avatar_box": (x_offset, 0, x_offset + new_w, new_h),
            "mode": "avatar-capped" if capped else "avatar-full-width",
            "avatar_scaled": (new_w, new_h),
            "avatar_source": (src_w, src_h),
        })

    if author_line:
        pass  # 署名已并入副标题

    if out_path:
        os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
        canvas.save(out_path, "JPEG", quality=92, optimize=True, progressive=True)
        info["path"] = out_path
    return info


def _draw_title_block(draw, width, height, title, subtitle, text_color,
                      area_top, area_bottom, info, max_width_ratio=0.86, canvas=None):
    """在 [area_top, area_bottom) 区域内居中绘制标题与副标题，空间不足时加压暗层。"""
    max_width = int(width * max_width_ratio)
    area_height = max(1, area_bottom - area_top)

    # 标题字号自适应
    size = 92
    while size > 40:
        font = load_font(size, bold=True)
        lines = wrap_text(title, font, max_width, draw)
        line_h = int(size * 1.42)
        sub_font = load_font(max(24, int(size * 0.40)))
        sub_lines = wrap_paragraphs(subtitle, sub_font, max_width, draw) if subtitle else []
        sub_h = int(max(24, int(size * 0.40)) * 1.5) * len(sub_lines)
        block_h = line_h * len(lines) + (int(size * 0.55) + sub_h if sub_lines else 0)
        if block_h <= area_height * 0.78 and len(lines) <= 4:
            break
        size -= 4

    font = load_font(size, bold=True)
    lines = wrap_text(title, font, max_width, draw)
    line_h = int(size * 1.42)
    sub_size = max(24, int(size * 0.40))
    sub_font = load_font(sub_size)
    sub_lines = wrap_text(subtitle, sub_font, max_width, draw) if subtitle else []
    sub_line_h = int(sub_size * 1.5)
    gap = int(size * 0.55)
    block_h = line_h * len(lines) + ((gap + sub_line_h * len(sub_lines)) if sub_lines else 0)

    inside_avatar = area_top == 0 and area_bottom == height
    use_scrim = (not inside_avatar) and (block_h + 120 > area_height)
    if use_scrim and canvas is not None:
        # 空间不够时，在头像下缘叠半透明压暗层
        scrim_h = min(area_top, block_h + 220)
        overlay = Image.new("RGBA", (width, scrim_h), (0, 0, 0, 0))
        odraw = ImageDraw.Draw(overlay)
        for i in range(scrim_h):
            alpha = int(150 * (i / float(max(1, scrim_h - 1))) ** 1.5)
            odraw.line([(0, i), (width, i)], fill=(0, 0, 0, alpha))
        canvas.paste(Image.alpha_composite(
            canvas.crop((0, area_top - scrim_h, width, area_top)).convert("RGBA"), overlay
        ).convert("RGB"), (0, area_top - scrim_h))
        area_top = area_top - scrim_h
        area_height = max(1, area_bottom - area_top)
        text_color = (250, 250, 250)

    y = area_top + max(24, (area_height - block_h) // 2)
    for line in lines:
        line_w = draw.textlength(line, font=font)
        draw.text(((width - line_w) / 2, y), line, font=font, fill=text_color)
        y += line_h

    if sub_lines:
        y += gap
        muted = mix(text_color, info.get("fill_rgb") or (40, 40, 40), 0.30)
        for line in sub_lines:
            line_w = draw.textlength(line, font=sub_font)
            draw.text(((width - line_w) / 2, y), line, font=sub_font, fill=muted)
            y += sub_line_h

    info["title_lines"] = lines
    info["subtitle_lines"] = sub_lines
    info["text_rgb"] = text_color
    info["title_size"] = size
