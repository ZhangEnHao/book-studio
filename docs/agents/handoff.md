# 交接：代码里查不到的事实

- 用户非程序员；说清做了什么/下一步，别解释 Cookie/F12/端口/并发。
- 知乎少回吐（主页188/接口176）：删除、审核中或仅特定人可见，非抓取失败。
- 深色主题是用户选的，别改回「跟随系统」。
- 345 篇首抓 961s，535s 是 1815 张图（原串行）。
- 专栏仅在详情 SSR `article.column`，列表 JSON 无；仅唯一缺号补入。
- `gh` 未装；规格暂放 `docs/specs/`，装好后按 issue-tracker.md 操作。
- 数据目录改 `book-studio`，首启迁 `zhihu-studio` 并留备份；新旧环境变量均认。
- favicon 不动；`pack.json` 的 `icon`/`loginLabel` 管设置页图标与登录文案。
- 雪球 PC 或触发 567 拦截无法登录，见 `packs/xueqiu-spyder/PACK.md`。
- 知乎风控会返回 200 空正文；现标失败、补抓、连续 3 篇急停。
