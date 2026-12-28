#!/usr/bin/env python3
"""视觉近重复图片合并：找出知乎按用户加水印产生的同一张图副本。

知乎会给同一张原图加「知乎 @xxx」水印并生成不同的 v2-<hash> 地址与字节，
正文里同一位置连插两次时，两个副本的 URL 和字节哈希都不相同：
按地址去重、按字节去重都漏掉，结果书里连出两张一模一样的图、还多占一份体积。

比较时裁掉右下角水印区域，只比对画面主体；真正的两帧不同内容（字幕/时间变化）
差异远大于阈值，不会被误合并。

输入 JSON：
    {"items": [{"file": "img-xxx.jpg", "path": ".../_assets/img-xxx.jpg"}]}
输出 JSON：
    {"map": {"dup.jpg": "canonical.jpg"}, "stats": {"input": N, "merged": M}}
"""
from __future__ import annotations

import json
import os
import sys

from PIL import Image, ImageOps

SIG_SIZE = 64
CROP_RIGHT = 0.75
CROP_BOTTOM = 0.85
MEAN_DIFF_LIMIT = 0.004
BIG_DIFF_LIMIT = 8
AHASH_HAMMING_LIMIT = 4


def signature(image: Image.Image) -> bytes:
    """裁掉右下角水印后取 64x64 灰度指纹。"""
    width, height = image.size
    box = (0, 0, max(1, int(width * CROP_RIGHT)), max(1, int(height * CROP_BOTTOM)))
    return image.crop(box).convert("L").resize((SIG_SIZE, SIG_SIZE), Image.LANCZOS).tobytes()


def ahash(sig: bytes) -> int:
    avg = sum(sig) / len(sig)
    bits = 0
    for index, value in enumerate(sig):
        if value >= avg:
            bits |= 1 << (index % 64)
    return bits


def is_same_visual(a: bytes, b: bytes) -> bool:
    total = sum(abs(x - y) for x, y in zip(a, b))
    if total / (len(a) * 255) > MEAN_DIFF_LIMIT:
        return False
    big = sum(1 for x, y in zip(a, b) if abs(x - y) > 40)
    return big <= BIG_DIFF_LIMIT


def make_record(logical: str, size: int, image: Image.Image) -> dict:
    sig = signature(image)
    return {"file": logical, "size": size, "dim": image.size, "sig": sig, "hash": ahash(sig)}


def plan_records(records: list[dict]) -> tuple[dict[str, str], dict[str, int]]:
    """按视觉指纹合并近重复记录；每条记录含 file/size/dim/sig/hash。"""
    # 小文件优先当正本：合并后成书体积最小
    records = sorted(records, key=lambda r: (r["size"], r["file"]))
    by_dim: dict[tuple[int, int], list[dict]] = {}
    mapping: dict[str, str] = {}
    for record in records:
        bucket = by_dim.setdefault(record["dim"], [])
        match = None
        for kept in bucket:
            if (record["hash"] ^ kept["hash"]).bit_count() > AHASH_HAMMING_LIMIT:
                continue
            if is_same_visual(record["sig"], kept["sig"]):
                match = kept
                break
        if match:
            mapping[record["file"]] = match["file"]
        else:
            bucket.append(record)
    return mapping, {"input": len(records), "merged": len(mapping)}


def plan(input_items: list[dict]) -> tuple[dict[str, str], dict[str, int]]:
    records = []
    for item in input_items:
        logical = str(item.get("file") or "")
        path = str(item.get("path") or "")
        if not logical or not path or not os.path.isfile(path):
            continue
        try:
            with Image.open(path) as opened:
                image = ImageOps.exif_transpose(opened)
                image.load()
                records.append(make_record(logical, os.path.getsize(path), image))
        except Exception:  # noqa: BLE001  坏图不参与合并，按原样进书
            continue
    return plan_records(records)


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print("usage: image-dedupe.py <input.json> <output.json>", file=sys.stderr)
        return 2
    with open(argv[1], "r", encoding="utf-8") as handle:
        config = json.load(handle)
    mapping, stats = plan(config.get("items") or [])
    with open(argv[2], "w", encoding="utf-8") as handle:
        json.dump({"map": mapping, "stats": stats}, handle, ensure_ascii=False)
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
