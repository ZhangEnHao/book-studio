# 雪球引擎包（xueqiu-spyder）

参考本机 `xueqiu-spyder` skill（`C:\Users\git\.dsh\skills\xueqiu-spyder`）接入文集工作台的抓取引擎包。

## 分层

- `vendor/`：skill 的抓取副本（`config.py` / `crawler.py` / `book_crawler.py` / `htmldown.py` / `archive.py` / `cover.py`），
  把分页等待接入全局节奏器、并让 Chrome 路径按需探测；另按宿主实测修正用户资料查询：
  按目标 `id` 请求 `/user/show.json?id=<uid>` 并校验返回 `id`，不匹配时回退到目标动态列表的 `status.user`（同样校验 `id`），
  头像地址规整为可下载的原图 URL。其余抓取语义与 skill 保持一致（本机 skill 原文件未改）。
  `vendor/cover.py` 是 skill 副本（不再被封面合成调用）；封面合成实际用**包根 `cover.py`**
  （与知乎包同一份实现、同一套 48:69 模糊延伸规格），包根优先于 `vendor/`，
  联网（`cover.render`）与离线重排（宿主直接调包根 `cover.py`）走同一个模块。
- `adapter.py`：把雪球状态条目归一化成宿主 `ItemRef` / `ItemRecord` / `AuthorProfile`，
  实现 `hello` / `auth.status` / `auth.login` / `profile.resolve` / `source.list` / `item.detail` / `asset.fetch` / `cover.render` / `selftest` / `shutdown`。
- `classify-rules.json`：雪球通用投资领域分类规则（由 `pack.json` 的 `classifyRules` 声明），
  适用于任意雪球作者；书目录的 `_classify_rules.json` 仍可覆盖。
  除主题词表外还含通用上市公司词表 `companyTopics`：标题提到名单中的公司或旗下 IP 且同公司达到 `companyMinDocs` 篇时，
  按公司名单独成章（如「广汇能源」「海螺水泥」「泡泡玛特」），单篇仍按主题归类，避免碎章。
  标题句式还覆盖「投资人物」（投资大师原文/信件/股东会）、「人物访谈」（演讲/访谈/录像）、「高尔夫」等通用题材，
  并避免把「量化工具」里的「化工」误判成化工行业。
- `engine.py` / `runtime.py`：NDJSON 协议服务进程（端口文件握手）。每条命令有 45s 硬看门狗：
  后台 Chrome 卡死导致 Playwright 传输层无限等待时，明确报「浏览器无响应」、只关闭雪球专用调试端口上的 Chrome
  （自启的按 pid 结束，复用的走 CDP `Browser.close`）并让宿主下轮重启干净引擎；
  不会拖到宿主的 90s 空闲超时，也不会碰用户自己的浏览器。
  **命令必须留在固定的 `xueqiu-worker` 线程执行**（Playwright sync API 绑定创建它的线程/greenlet），
  看门狗只在独立线程计时，绝不能把命令挪进新线程，否则每轮都报「Playwright connection closed」。

## 内容映射

| 新建任务内容类型 | `source.list` kind | 数据接口 | 条目 kind |
| --- | --- | --- | --- |
| 专栏长文 | `article` | `/statuses/original/timeline.json` | `article` |
| 全部发帖 | `activity` | `/v4/statuses/user_timeline.json` | `article` / `answer` |
| 仅动态 | `answer` | `/v4/statuses/user_timeline.json` | `answer` |

正文获取按「列表缓存 → 同源详情 JSON `/statuses/show.json?id=` → 单次 DOM 兜底」路由：
- 专栏长文列表只给问答/开头摘要（即使不以 `...` 结尾、也没有 `text` 字段），**一律需要补详情**；
  短动态列表若已给全正文则直接用缓存，不额外联网。
- `/statuses/show.json` 已返回 403 `unknown error`（该接口不可用），不等于整站风控：
  直接转 `https://www.xueqiu.com/<uid>/<id>` 的 DOM 详情页取完整 SSR 正文（25s 超时，直连 www 主域）。
  详情页加载超时可能只渲染出前半段，此时不再把部分 DOM 当完整正文返回，计入本次失败、下轮补抓。
- 详情接口或 DOM 拿到的 HTML 转不出可读正文时不算成功；**摘要也绝不当完整正文写进书里**：
  列表缓存截断且兜底全失败时清掉正文并计入连续失败，宿主标为失败待补抓、连续 3 篇急停。
- 正文完好但本地图片文件丢失时，宿主用 `asset.fetch` 按记录中的原图地址只补缺失图片，不重抓正文。
- PC 雪球可能触发 HTTP 567「请求异常已被安全策略拦截」或 EdgeOne「Security Verification」验证页；
  详情 JSON、DOM 兜底与列表分页任一处命中后都立刻停止本轮并给出明确提示（受限通常数小时后自动解除）。

作者资料：登录态 `/user/show.json?user_id=`/`?uid=` 会忽略参数返回当前登录账号；
必须用 `?id=<uid>` 并校验返回 `id`，不匹配时回退目标动态列表的 `status.user`（同样校验 `id`）。
头像 `profile_image_url` 是逗号分隔相对路径，原图前缀 `https://xavatar.imedao.com/`。

浏览器复用：已有调试端口直接连接，不重复拉起；没有时经跨进程锁启动**单个最小化、非无头** Chrome
并保留独立持久化配置（不用无头模式，避免风控与账号受限），也不会关闭用户正在用的浏览器。

雪球不支持评论抓取，任务编辑器会隐藏评论开关；登录为可选（匿名可读），不带 Cookie 自动导入。

## 抓取频率

统一走包根 `pacer.py`（与知乎包逐字节一致，新增引擎直接复制）：连续成功只收紧到随本会话累计请求数抬高的下限（默认 2s 起步，约 1.4s→2.1s→2.8s）；403/429/5xx/567、列表风控页、200 空正文均立即 ×2.5 退让并进入至少 20 次请求的冷却期，连续风控指数退避到 30s 上限。宿主注入协调器时与所有引擎共用同一份节奏。详见 `docs/pacing-policy.md`。

## 目录

```text
pack.json
icon.png
adapter.py
classify-rules.json
cover.py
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
