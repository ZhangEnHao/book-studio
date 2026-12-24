# 雪球引擎包（xueqiu-spyder）

参考本机 `xueqiu-spyder` skill（`C:\Users\git\.dsh\skills\xueqiu-spyder`）接入文集工作台的抓取引擎包。

## 分层

- `vendor/`：skill 的抓取副本（`config.py` / `crawler.py` / `book_crawler.py` / `htmldown.py` / `archive.py` / `cover.py`），
  把分页等待接入全局节奏器、并让 Chrome 路径按需探测；另按宿主实测修正用户资料查询：
  按目标 `id` 请求 `/user/show.json?id=<uid>` 并校验返回 `id`，不匹配时回退到目标动态列表的 `status.user`（同样校验 `id`），
  头像地址规整为可下载的原图 URL。其余抓取语义与 skill 保持一致（本机 skill 原文件未改）。
- `adapter.py`：把雪球状态条目归一化成宿主 `ItemRef` / `ItemRecord` / `AuthorProfile`，
  实现 `hello` / `auth.status` / `auth.login` / `profile.resolve` / `source.list` / `item.detail` / `asset.fetch` / `cover.render` / `selftest` / `shutdown`。
- `classify-rules.json`：雪球通用投资领域分类规则（由 `pack.json` 的 `classifyRules` 声明），
  适用于任意雪球作者；书目录的 `_classify_rules.json` 仍可覆盖。
- `engine.py` / `runtime.py`：NDJSON 协议服务进程（端口文件握手）。

## 内容映射

| 新建任务内容类型 | `source.list` kind | 数据接口 | 条目 kind |
| --- | --- | --- | --- |
| 专栏长文 | `article` | `/statuses/original/timeline.json` | `article` |
| 全部发帖 | `activity` | `/v4/statuses/user_timeline.json` | `article` / `answer` |
| 仅动态 | `answer` | `/v4/statuses/user_timeline.json` | `answer` |

正文获取按「列表缓存 → 同源详情 JSON `/statuses/show.json?id=` → 单次 DOM 兜底」路由，
列表已给全的正文不再联网，需补详情时复用已预热页面而不逐篇导航；
DOM 兜底短超时、单次尝试，避免每篇 25s×2 把整轮拖慢。

浏览器复用：已有调试端口直接连接，不重复拉起；没有时经跨进程锁启动**单个最小化、非无头** Chrome
并保留独立持久化配置（不用无头模式，避免风控与账号受限），也不会关闭用户正在用的浏览器。

雪球不支持评论抓取，任务编辑器会隐藏评论开关；登录为可选（匿名可读），不带 Cookie 自动导入。

## 目录

```text
pack.json
icon.png
adapter.py
classify-rules.json
engine.py
pacer.py
runtime.py
requirements.txt
vendor/config.py
vendor/crawler.py
vendor/book_crawler.py
vendor/htmldown.py
vendor/archive.py
vendor/cover.py
```
