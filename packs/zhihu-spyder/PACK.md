# 引擎包：zhihu-spyder

把本地 `zhihu-spyder` 技能（抓取知乎作者回答/文章的那个 Python 技能）包成工作台可调用的引擎服务；同时支持该用户赞同过的回答与文章（`kind: "liked"`）。

## 目录

```
packs/zhihu-spyder/
├── pack.json          # 包清单：capabilities / 启动命令 / 参数 schema
├── engine.py          # NDJSON 协议服务（TCP + 端口文件握手）
├── runtime.py         # 报文、日志桥、取消
├── adapter.py         # 命令实现：浏览器驱动 / HTTP 驱动选择
├── cover.py           # 封面合成（Pillow）：48:69、模糊延伸、书名排版
├── imageopt.py        # EPUB 图片压缩（Pillow）：去重 + 高画质 JPEG/WebP
├── http_driver.py     # 免 Chrome 的 HTTP 驱动（Cookie + JSON/HTML 双路 + 可选签名器）
├── pagination.py      # 游标分页策略（>1000 条的关键）
├── vendor/            # 技能代码副本（session / zhihu_crawler / liked / htmldown / comments / archive / config）
└── requirements.txt
```

## 两种驱动

| | HTTP + Cookie | 浏览器（Chrome） |
|---|---|---|
| 需要 Chrome | 不需要 | 需要 |
| 列表 | 原创：JSON 游标分页，触到深分页上限自动转 HTML 分页续抓；赞同：v3 活动流分页 | 原创：浏览器会话内翻页；赞同：同一 v3 活动流 |
| 正文 | SSR 内容页 / `.RichText` 兜底 | 接口 → SSR → DOM 三层降级 |
| 评论 | 需签名器 | 完整 |
| 配置 | 设置页粘贴 Cookie | 设置页点「登录知乎」 |

环境变量（由宿主自动注入，也可在设置页 `packEnv` 里加）：

| 变量 | 作用 |
|---|---|
| `ZHIHU_STUDIO_COOKIE` | 知乎 Cookie（HTTP 模式必需） |
| `ZHIHU_STUDIO_DRIVER` | `auto` / `http` / `browser` |
| `ZHIHU_STUDIO_SIGNER_CMD` | 可选签名器命令：stdin 收 `{d_c0,url}`，stdout 出 `x-zse-96` |
| `ZHIHU_STUDIO_BASE_URL` | 覆盖站点地址（自建镜像、内网代理、回归测试） |
| `ZHIHU_PROFILE_DIR` | 浏览器登录态目录 |
| `ZHIHU_DEBUG_PORT` | Chrome 调试端口 |
| `ZHIHU_REQUEST_DELAY` | 请求间隔（秒） |
| `ZHIHU_IMAGE_CONCURRENCY` | 图片下载并发（1–8；宿主按设置页的「图片并发」传入） |

## 协议（v1）

一行一个 JSON 报文。请求：

```json
{"id":"r1","cmd":"source.list","args":{"target":"shi-san-42-49","kind":"answer","driver":"http"},"token":"..."}
```

事件：

```json
{"id":"r1","t":"log","level":"info","msg":"第 42 页新增 20 条（累计 840）","scope":"http"}
{"id":"r1","t":"item","item":{"id":"9001","kind":"answer","url":"https://...","voteup":1284}}
{"id":"r1","t":"result","data":{"count":1200,"mode":"http"}}
```

命令：`hello` / `auth.status` / `auth.login` / `profile.resolve` / `source.list` /
`item.detail` / `comments.fetch` / `asset.fetch` / `cover.render` / `selftest` / `shutdown`。

## 赞同列表（`source.list` 的 `kind = "liked"`）

- 能力声明：`capabilities.sources` 含 `author_liked`（`pack.json` 与 `hello` 都声明）。
- 真实入口（2026-12-22 登录态实测）：`/api/v3/moments/<url_token>/activities`，跟随 `paging.next`，`paging.is_end` 结束。个人主页 `/people/<token>/likes` 实测 404，不要照猜的 `/members/<token>/likes` 写接口。
- 活动流每页约 7 条，混有 `MEMBER_CREATE_PIN` / `MEMBER_VOTE_PIN` / `MEMBER_FOLLOW_*` / `feed` 等；只收 `verb=MEMBER_VOTEUP_ANSWER` 且 `target.type=answer`、或 `verb=MEMBER_VOTEUP_ARTICLE` 且 `target.type=article`。其他动作跳过并记数，不静默丢弃。
- 每页新产生的 `item` 仍是 `kind: "answer"` 或 `kind: "article"`，并带 `author` / `authorToken`（原作者）；`item.detail` 也保留原作者。发表时间、赞同数、评论数取原内容自身，不是赞同动作时间。
- 本人赞同会标「仅自己可见」；看别人只能取到对方公开的赞同。HTTP 与浏览器共用 `vendor/liked.py` 的纯归一化，仅分页/取数不同。
- 浏览器接口响应在 Python 侧解析 JSON（`session.py`）：知乎的回答/问题 id 已超过 JS 安全整数上限（实测 19 位），页面内 `JSON.parse` 会把 id 舍入成错误值，随后取正文 404。

## 文章专栏归属（`column`，1.3.0 起）

- 文章详情的 `column` 只保留 `{id, title, url?, articlesCount?}`，经 `ItemRecord.column` 交给宿主做专栏成组与溯源；回答、旧缓存或没有专栏的页面不带该字段。
- HTTP 驱动从内容页 SSR 的 `article.column` 提取（`_detail_payload`）；列表 JSON/SSR 与该字段同名时也沿用。浏览器驱动在 `vendor/zhihu_crawler.py` 的 `_normalize` / 详情 API / `_from_ssr` 三处透传，适配器统一成 camelCase。
- `articlesCount` 可能滞后，宿主不拿它截断篇数；个别文章实测 `hasColumn=false`、`contributions=[]`（第四章没挂进自身专栏），所以专栏不是唯一证据，宿主还有标题篇章序号规则与唯一缺号补全。

## 封面为什么在这个包里

宿主（Node）零依赖、不装图像库，所以「把图片和文字画到一张 1200×1725 的 JPEG 上」以及
「打 EPUB 前把几千张图压到更小」都落在有 Pillow 的一侧——也就是本包。分工仍然是清楚的：

- **本包**：抓取 + 封面合成 + EPUB 图片压缩（所有像素活儿）；
- **宿主**：分类、排序、正文排版、装书、EPUB 结构。

`cover.render` 的入参是宿主的绝对路径，出参是写好的文件路径与规格信息（画布尺寸、
书名行数与字号、图片框），协议上不传二进制：

```json
{"imagePath":".../_assets/avatar.jpg","outDir":".../_assets","title":"某某文集",
 "subtitle":"最后更新：2026-10-15 09:00 · 归档时间：2026-12-16 21:30","style":"blur"}
```

规格（与 `zhihu-spyder` 技能的 `cover.py` 一致，底色换成默认「模糊延伸」）：画布 48:69 →
1200×1725；图片顶部对齐、撑满宽度、等比缩放、绝不拉伸；竖长图高度封顶 80%；交界 16px 羽化；
书名粗体居中、自动折行、字号自适应、不带书名号；副标题约为书名 0.33 倍（宿主传「最后更新」与「归档时间」，本包只负责画）。
`style` 可取值 `blur`（默认）/ `card` / `bleed`。

`hello` 里会按 Pillow 是否可用**动态**声明 `cover` 能力位：装不上 Pillow 时宿主自动退回文字封面页，
不报错、不影响出书。

## EPUB 图片压缩

打 EPUB 前宿主把本书用到的图片交给 `imageopt.py` 一次处理完，协议同样是输入输出两个 JSON 文件：

```json
{"outputDir":".../runtime/epub-images-xxxx","maxEdge":1800,
 "jpegQuality":90,"webpQuality":88,"animQuality":84,
 "items":[{"file":"img-xxx.jpg","path":".../_assets/img-xxx.jpg"}]}
```

- 先按原始字节去重：知乎常把同一张图挂多个 URL，过去会因 URL 不同而重复进包。
- 静态图长边封顶 1800px；无透明通道的 PNG/JPEG/BMP 转成 4:4:4、质量 90 的 JPEG（文字不糊）；
  有透明通道的图与动图用 WebP，动图保留每帧时长与循环次数。
- 只有结果确实变小时才替换；更大或编码失败的图原样进包。Pillow 不可用时宿主只做去重，照常出书。
- 输出文件名取最终字节的 SHA-256，内容相同的图天然只进包一次；Markdown / HTML / 抓取缓存继续保留原图。

## 分页为什么要单独一层

`pagination.py` 的 `PaginationPolicy` 只回答三件事：什么时候继续、什么时候停、怎么不重复。
它不关心数据从哪来，所以：

- 知乎改接口 → 只改 `http_driver` 里的 `fetch_page`；
- 换协议/加签名器 → 只改 `_headers`；
- 分页语义（`is_end`、深分页上限、空页、重复页、失败重试）**永远一致**，不会各写一套。

这也是「>1000 条回答不再失败」的落点：串行 + 游标 + 页级容错，
而不是一次性把几十个 offset 丢进并发池。

## 替换技能代码

`vendor/` 是技能目录的副本。想用技能仓库里的最新代码：

```bash
# 方式 1：重新同步副本
cp <skill-dir>/{config,session,liked,zhihu_crawler,htmldown,archive,comments}.py vendor/

# 方式 2：直接指向真实技能目录（开发时更方便）
set ZHIHU_STUDIO_SKILL_DIR=<skill-dir>
```

两者都不需要改 `engine.py` / `adapter.py`，也不会影响工作台与成书流水线。

注意：`cover.py` **不在** `vendor/` 里——它属于包（排版活儿），不属于技能副本。

## 依赖

```bash
pip install -r requirements.txt   # playwright / markdown / Pillow
```

`playwright` 只在浏览器驱动下需要（连本机 Chrome 的调试端口，不需要 `playwright install chromium`）；
HTTP 模式下只用标准库。
