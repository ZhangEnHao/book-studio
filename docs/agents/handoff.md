# 交接：代码里查不到的事实

- 用户非程序员；说清做了什么/下一步，别讲技术细节。
- 知乎少回吐（188/176）：删除/审核中/仅特定人可见，非抓取失败。
- 深色主题是用户选的，别改回跟随系统。
- 345 篇首抓 961s，535s 下 1815 张图。
- 专栏只在详情 SSR `article.column`，列表 JSON 无；仅补唯一缺号。
- `gh` 未装；规格放 `docs/specs/`；数据目录 `book-studio`，首启迁旧名留备份。
- favicon 不动；`pack.json` 的 `icon`/`loginLabel` 管设置页图标与文案。
- 雪球 PC 易触发 567，正文走 www DOM（见 `packs/xueqiu-spyder/PACK.md`）。
- 知乎风控 200 空正文即失败；连续 3 篇急停、补抓。
- 抓取频率见 `docs/pacing-policy.md`；新引擎复制包内 `pacer.py`。
- 分类 29 主题；「其他」是准确优先兜底，别硬塞。
