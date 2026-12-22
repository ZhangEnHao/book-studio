#!/usr/bin/env python3
"""EPUB 图片压缩：在几乎不降画质的前提下，把书里的图片压到最小。

只依赖 Pillow，由宿主在打 EPUB 前批量调用一次。协议走文件，不走管道：
    python imageopt.py <input.json> <output.json>

输入 JSON：
    {
      "outputDir": ".../runtime/epub-images-xxxx",
      "maxEdge": 1800,
      "jpegQuality": 90,
      "webpQuality": 88,
      "animQuality": 84,
      "items": [{"file": "img-xxx.jpg", "path": ".../_assets/img-xxx.jpg"}]
    }

输出 JSON：
    {
      "results": [
        {"file": "img-xxx.jpg", "output": "e-0123456789abcdef.jpg",
         "mediaType": "image/jpeg", "bytes": 12345, "originalBytes": 67890,
         "kind": "jpeg"}
      ],
      "errors": [],
      "stats": {"inputBytes": 67890, "outputBytes": 12345, "optimized": 1, "kept": 0}
    }

命名用最终字节的 SHA-256 前 16 位：内容相同的图片天然只进包一次。
单张失败不影响整本书——宿主收到 errors 后会把那张图按原样塞回 EPUB。
"""

from __future__ import annotations

import hashlib
import io
import json
import os
import sys
import tempfile

from PIL import Image, ImageOps

FORMAT_META = {
    "JPEG": ("image/jpeg", ".jpg"),
    "PNG": ("image/png", ".png"),
    "WEBP": ("image/webp", ".webp"),
    "GIF": ("image/gif", ".gif"),
    "BMP": ("image/bmp", ".bmp"),
    "TIFF": ("image/tiff", ".tif"),
}


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def fit(image: Image.Image, max_edge: int) -> Image.Image:
    """只缩长边；常见电纸书 1600~1800px 就到顶了，再大只是白扛字节。"""
    width, height = image.size
    if max_edge <= 0 or max(width, height) <= max_edge:
        return image
    scale = max_edge / float(max(width, height))
    size = (max(1, int(round(width * scale))), max(1, int(round(height * scale))))
    return image.resize(size, Image.LANCZOS)


def detect_meta(data: bytes, filename: str) -> tuple[str, str]:
    try:
        with Image.open(io.BytesIO(data)) as probe:
            fmt = (probe.format or "").upper()
            if fmt in FORMAT_META:
                return FORMAT_META[fmt]
    except Exception:  # noqa: BLE001  坏图按扩展名兜底
        pass
    lower = (filename or "").lower()
    for suffix, meta in (
        (".png", ("image/png", ".png")),
        (".gif", ("image/gif", ".gif")),
        (".webp", ("image/webp", ".webp")),
        (".jpeg", ("image/jpeg", ".jpg")),
        (".jpg", ("image/jpeg", ".jpg")),
    ):
        if lower.endswith(suffix):
            return meta
    return ("image/jpeg", ".jpg")


def save_webp(image: Image.Image, quality: int, icc: bytes | None) -> bytes:
    kwargs = {"quality": quality, "method": 6}
    if icc:
        kwargs["icc_profile"] = icc
    # 用真实文件而不是 BytesIO：某些 Pillow/系统组合写渐进 JPEG 或大 WebP 会报
    # "Suspension not allowed here"，磁盘临时文件没有这个限制。
    with tempfile.TemporaryFile() as fp:
        image.save(fp, "WEBP", **kwargs)
        fp.seek(0)
        return fp.read()


def save_jpeg(image: Image.Image, quality: int, icc: bytes | None) -> bytes:
    kwargs = {"quality": quality, "subsampling": 0}  # 4:4:4，文字截图不糊
    if icc:
        kwargs["icc_profile"] = icc
    # 某些 Pillow + libjpeg 组合在 optimize + 4:4:4 下会抛 "Suspension not allowed here"；
    # 退到不 optimize 仍然是无损色彩采样的高画质 JPEG，只是少省几个字节。
    for extra in ({"optimize": True}, {}):
        try:
            with tempfile.TemporaryFile() as fp:
                image.save(fp, "JPEG", **kwargs, **extra)
                fp.seek(0)
                return fp.read()
        except OSError:
            continue
    raise RuntimeError("JPEG 编码失败")


def optimize_animated(source: Image.Image, data: bytes, max_edge: int, quality: int) -> bytes | None:
    frames: list[Image.Image] = []
    durations: list[int] = []
    for index in range(source.n_frames):
        source.seek(index)
        frames.append(fit(source.convert("RGBA"), max_edge))
        durations.append(max(10, int(source.info.get("duration") or 100)))
    loop = int(source.info.get("loop") or 0)
    kwargs = {
        "save_all": True,
        "append_images": frames[1:],
        "duration": durations,
        "loop": loop,
        "quality": quality,
        "method": 6,
    }
    icc = source.info.get("icc_profile")
    if icc:
        kwargs["icc_profile"] = icc
    with tempfile.TemporaryFile() as fp:
        try:
            frames[0].save(fp, "WEBP", minimize_size=True, **kwargs)
        except TypeError:  # 老 Pillow 没有 minimize_size
            fp.seek(0)
            fp.truncate()
            frames[0].save(fp, "WEBP", **kwargs)
        fp.seek(0)
        result = fp.read()
    return result if len(result) < len(data) else None


def optimize_one(data: bytes, filename: str, options: dict) -> tuple[bytes, str, str, str]:
    """返回 (bytes, mediaType, ext, kind)。kind='kept' 表示没压缩收益。"""
    with Image.open(io.BytesIO(data)) as opened:
        fmt = (opened.format or "").upper()
        max_edge = options["maxEdge"]
        if fmt == "GIF" and getattr(opened, "n_frames", 1) > 1:
            result = optimize_animated(opened, data, max_edge, options["animQuality"])
            if result:
                return result, "image/webp", ".webp", "webp-anim"
            return data, *detect_meta(data, filename), "kept"

        image = ImageOps.exif_transpose(opened)
        image.load()
        icc = image.info.get("icc_profile") or opened.info.get("icc_profile")
        has_alpha = image.mode in ("RGBA", "LA") or ("transparency" in image.info)
        image = fit(image, max_edge)

        if has_alpha:
            result = save_webp(image.convert("RGBA"), options["webpQuality"], icc)
            if len(result) < len(data):
                return result, "image/webp", ".webp", "webp-alpha"
        elif fmt in ("JPEG", "PNG", "WEBP", "BMP", "TIFF", "GIF"):
            rgb = image.convert("RGB")
            if fmt == "WEBP":
                result = save_webp(rgb, options["webpQuality"], icc)
                if len(result) < len(data):
                    return result, "image/webp", ".webp", "webp"
            else:
                result = save_jpeg(rgb, options["jpegQuality"], icc)
                if len(result) < len(data):
                    return result, "image/jpeg", ".jpg", "jpeg"
        elif fmt == "PNG":
            with tempfile.TemporaryFile() as fp:
                image.save(fp, "PNG", optimize=True)
                fp.seek(0)
                result = fp.read()
            if len(result) < len(data):
                return result, "image/png", ".png", "png"
        else:
            with tempfile.TemporaryFile() as fp:
                image.save(fp, "PNG", optimize=True)
                fp.seek(0)
                result = fp.read()
            if len(result) < len(data):
                return result, "image/png", ".png", "png"

    media, ext = detect_meta(data, filename)
    return data, media, ext, "kept"


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print("usage: imageopt.py <input.json> <output.json>", file=sys.stderr)
        return 2
    with open(argv[1], "r", encoding="utf-8") as handle:
        config = json.load(handle)
    output_dir = os.path.abspath(config["outputDir"])
    os.makedirs(output_dir, exist_ok=True)
    options = {
        "maxEdge": int(config.get("maxEdge") or 1800),
        "jpegQuality": int(config.get("jpegQuality") or 90),
        "webpQuality": int(config.get("webpQuality") or 88),
        "animQuality": int(config.get("animQuality") or 84),
    }

    results: list[dict] = []
    errors: list[dict] = []
    seen_original: dict[str, dict] = {}
    seen_output: dict[str, dict] = {}
    stats = {"inputBytes": 0, "outputBytes": 0, "optimized": 0, "kept": 0}

    for item in config.get("items") or []:
        logical = str(item.get("file") or "")
        source_path = os.path.abspath(str(item.get("path") or ""))
        try:
            with open(source_path, "rb") as handle:
                data = handle.read()
            stats["inputBytes"] += len(data)
            original_hash = digest(data)
            if original_hash in seen_original:
                result = dict(seen_original[original_hash])
                result["file"] = logical
                results.append(result)
                stats["outputBytes"] += result["bytes"]
                continue
            try:
                raw, media, ext, kind = optimize_one(data, logical, options)
            except Exception:  # noqa: BLE001  单张图坏掉就原样保留
                raw, media, ext, kind = data, *detect_meta(data, logical), "kept"
            output_hash = digest(raw)
            if output_hash in seen_output:
                output = seen_output[output_hash]["output"]
            else:
                output = f"e-{output_hash[:16]}{ext}"
                with open(os.path.join(output_dir, output), "wb") as handle:
                    handle.write(raw)
                seen_output[output_hash] = {"output": output}
            result = {
                "file": logical,
                "output": output,
                "mediaType": media,
                "bytes": len(raw),
                "originalBytes": len(data),
                "kind": kind,
            }
            seen_original[original_hash] = result
            results.append(result)
            stats["outputBytes"] += len(raw)
            if kind == "kept":
                stats["kept"] += 1
            else:
                stats["optimized"] += 1
        except Exception as exc:  # noqa: BLE001  文件都读不到时交给宿主兜底
            errors.append({"file": logical, "error": str(exc)})

    with open(argv[2], "w", encoding="utf-8") as handle:
        json.dump({"results": results, "errors": errors, "stats": stats}, handle, ensure_ascii=False)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
