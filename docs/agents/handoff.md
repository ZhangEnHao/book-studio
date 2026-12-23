# 交接：代码里查不到的事实

- 用户不是程序员。说清做了什么、没做什么、下一步；别解释 Cookie / F12 / 端口 / 并发。
- 知乎有时少回吐（主页188、接口176）：删除、审核中或仅特定人可见，不是抓取失败。
- 深色主题是他亲手选的并已保存；别改回「跟随系统」。
- 实测：345 篇首抓 961s，约535s是1815张图（原串行）。
- 专栏只在详情 SSR `article.column`，列表 JSON 无；个别篇 `hasColumn=false`，仅唯一缺号才补入。
- `gh` 没装；规格暂放 `docs/specs/`，装好后按 `docs/agents/issue-tracker.md` 操作。
- 对外叫「文集工作台 / book-studio」，数据目录仍用 `zhihu-studio` 保住旧任务与主题；新旧数据环境变量均认。
- favicon 暂不动；引擎 `pack.json` 的 `icon` 与 `loginLabel` 控制设置页图标与登录文案。
