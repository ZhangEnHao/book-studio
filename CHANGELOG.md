# CHANGELOG

本文件记录**每一次改动**。README 只留「项目介绍 + 操作步骤」，过程与取舍都写在这里。

## 约定（改代码前请先读这一段）

- **只追加，不改写历史**：新条目加在 `## [未发布]` 下面，旧条目永远不动。
  这样任何人（包括 AI 助手）续写时只需读最上面一小段，不必回看全文。
- **一条改动一个条目**，标题行固定格式：`### YYYY-MM-DD · <type>(<scope>): <一句话>`
  （type/scope 沿用 Conventional Commits：feat / fix / refactor / docs / test / chore）。
- **正文固定四个字段**，缺一不可（这四个字段是「git log 里查不到、但下次改这里必须知道」的信息）：

  | 字段 | 写什么 |
  |---|---|
  | **改了什么** | 用户可见的行为变化，不要复述代码 |
  | **为什么** | 触发原因：bug 根因、需求原话、踩到的坑。**最重要的一栏** |
  | **影响面** | 兼容性、需要重建/重启、动了哪些约定 |
  | **验证** | 怎么确认它真的好了（测试名、实测数据、手动步骤） |

- 末尾附 `commit: <短 hash>`，方便回查 diff；**本条目自身所在的提交**没法写自己的 hash，
  统一写成 `见 git log --grep '…'`，其余条目照常写 hash。
- 已经发布过版本的，把 `## [未发布]` 的内容整段挪到 `## [x.y.z] - YYYY-MM-DD` 下并新建空的 `## [未发布]`。

---

## [未发布]

### 2026-12-28 · feat(classify): 「（第N<量词>）」式连载成组并按序号排序，同名开篇作引子

- **改了什么**
    - 系列识别新增「主干（第N<量词>）」写法：量词不写死（天/周/月/期/季/讲/更/夜…都认），只看「序号带一个量词、收在标题尾部」这个结构；支持「（第100天·收官）」「（第30天·月度复盘版）」这类括号内后缀、中文数字，以及裸写「主干 第7天」。问句形式（「如何评价《某某》第二季」）不算。
    - 与系列同名、标题里没写序号的那篇（总述/开篇）当引子（序号 0）排在最前，不再散进关键词主题。
    - 系列内部排序优先用分组时算好的序号（含引子 0、补号、专栏内序号），不再只从标题重推。
    - `CLASSIFIER_VERSION` 16→18（旧分区缓存失效重算）。
- **为什么**
    - 用户截图：远帆1612 的「如果自媒体还能赚钱，那我就用100天做一次真实实验（第N天）」共 99 篇，没有专栏元数据，旧规则认不出连载，全部散进「副业/职场」等主题且顺序按热度乱掉。
    - 旧写法只认「第N章/回/部」「（N）」「之N」；「第N天」里的量词不在任何一组的单位表里，`（第30天·月度复盘版）` 的括号内也不是纯数字。
    - 量词白名单是治标：换一个作者就写「第3更」「第2季」「第5夜」又认不出来，所以改成按结构认，并用「第一次/第一名/第二天」等语料负例守住边界（全语料扫下来，收紧到尾部后只剩 1 个组、无新增误组）。
- **影响面**
    - 只改 `src/host/book/series.ts` 与版本号、测试、文档；`packs/*/classify-rules.json` 与关键词表未动。
    - 这类标题的系列名就是标题主干（很长），目录名会是「01_如果自媒体还能赚钱，那我就用100天做一次真实实验」；`rules/README.md` 的分类词表口径不变。
- **验证**
    - 新增 `src/tests/unit-day-counted-series.test.ts` 3 项（抽出天数/后缀/中文数字/裸写与 更/季 等任意量词、第一次/第二天/第一周与问句不误认、99 篇归一组并按 0→4→…→100 排序）通过。
    - 真书回归：`远帆1612-yuanfan1612` 372 篇跑 `buildTopics`，该系列 99 篇（2 篇开篇序号 0 + 第4~100天），`副业` 从 137 降到 38。
    - 全量 `node --test` 412 项，388 通过 0 失败 24 跳过（Python 依赖的老项）。
- commit: 见 git log --grep '第N'

### 2026-12-28 · feat(classify): 用真语料重建通识词表，主题 20→29，「其他」占比 38%→21%

- **改了什么**
    - `rules/classify-rules.json` 升到 version 8：主题从 20 个扩到 29 个，新增外贸、体育、摄影、时尚、军事、美食、旅游、汽车、房产；原来的体育/游戏内容不再借道「影视」，汽车/新能源不再借道「科技」，时尚/机票/美食不再借道「生活」。
    - 删除/下沉过泛词（`工作`、`行业`、`收入`、`自我`、`重构`、`技术`、`天赋`、`人生`、`写`），删除会引发平局的国名/城市名。
    - 强信号词表、标题句式、领域闸口同步调整（影视/游戏句式按「作品名」分流，闸口只留无歧义信号并补候选出口）。
    - 分类器 `CLASSIFIER_VERSION` 15→16：纯 ASCII 关键词按词边界匹配，`ai` 不再命中 `said`/`email`，`hr` 不再命中 `three`。
- **为什么**
    - 用户在「根据现在所有爬取的内容重新审视关键字表」时要求准确分类。实测抓取的 31059 条内容（23 本有分类结果的书 + 2 本未分类的赞同合集）中，旧词表把 38% 的内容压进「其他」；外贸 300 多条、秦/汉史、黑手党/黑帮、足球/篮球、原神等整块内容没有归属或被别的主题吞掉。
    - 手标 198 条真实标题做基准：旧规则（经 buildTopics 全链路）46.5% → 新规则 68.7%；全语料（按书采样 8470 条）「其他」38.0% → 21.3%。
    - 泛词与国名/城市名会让两个主题并列 → 置信度门槛把本该有的主题退回「其他」，或同分时按文件顺序乱抢。
- **影响面**
    - 只改 `rules/classify-rules.json`、`src/host/book/classify.ts`（ASCII 词边界匹配）与文档；分类签名变化会让旧缓存失效并重算一次分区（首次全量重排会慢一次）。
    - 主题集合变大了，某本书现在出来的目录会多出新章节（如「外贸」「时尚」）；`packs/*/classify-rules.json` 的领域规则不受影响。
    - 测试期望随之更新：`原神` 从「影视」改判「游戏」、`新能源汽车` 归「汽车」、`短发发型` 归「时尚」、`坐飞机` 归「旅游」，以及 `"classifier":16`。
- **验证**
    - 全量：`node --test` 409 项，385 通过 0 失败 24 跳过（Python 依赖在沙箱里跳过的老项）。
    - 分类相关 6 个测试文件 58 项通过；新增 `src/tests/unit-classify-vocab.test.ts` 4 项（29 主题里 12 条通识问法、主题覆盖、ASCII 词边界、体育/游戏不再借道影视）。
    - 真实语料：规则全链路评测 8470 条「其他」21.3%；gold 198 条 68.7%。
    - `node scripts/check-doc-claims.mjs`、`node scripts/check-pacing.mjs` 通过。
- commit: 见 git log --grep '重建通识词表'

### 2026-12-28 · fix(zhihu): 专栏里混入未支持类型（视频等）时跳过而不是报错

- **改了什么**
    - 专栏 `/items` 里 `type` 不在 answer/article/pin 的条目（如 zvideo）归一化成空 id，由 `PaginationPolicy` 跳过，不再抛 `AttributeError`。
    - 空清单提示文案从「没抓到文章」改为「没抓到内容」。
- **为什么**
    - 用户问「专栏中可能会有回答、文章，都兼容了吗」；复查发现 `/items` 可能混入视频等未支持类型，旧归一化返回 None 会让 `PaginationPolicy` 在 `item.get('id')` 上崩掉。
- **影响面**
    - 只改 `packs/zhihu-spyder/http_driver.py` 与 `src/host/pipeline/stages.ts` 一句提示文案；支持的 answer/article/pin 行为不变。
- **验证**
    - `test_http_driver_column.py` 增加 zvideo 行：7 项通过（3 个支持条目全部取回、zvideo 跳过）。
    - `integration-http-column.test.js` 2 项通过（专栏同时取回 answer 与 article）；`check:pacing` / `check:docs` / `build` 通过。
- commit: 见 git log --grep '专栏里混入未支持类型'

### 2026-12-28 · fix(zhihu): 专栏清单改走 /items，修复多为回答的专栏抓不到内容

- **改了什么**
    - 专栏清单从 `/api/v4/columns/<id>/articles` 改为 `/api/v4/columns/<id>/items`，按每条 `type` 归一化成 answer / article / pin。
    - 专栏任务保留回答+文章两类条目（此前被强制成只有 article）；专栏总数取 `items_count`。
    - 浏览器驱动的专栏清单同样改走 `/items`（`iter_column_items`）。
- **为什么**
    - 用户反馈专栏 `https://www.zhihu.com/column/c_1241439636796358656`（「人生翻盘指南」）报「没抓到文章」。
    - 实测该专栏 `items_count=20`、`articles_count=0`，20 条全是**回答**；`/articles` 返回 `totals=0`。真正清单在 `/items`（200，20 条）。
    - 上一版把专栏固定当文章列，且 `kinds` 强制成 `['article']`，即使拿到回答也会被宿主过滤掉。
- **影响面**
    - 改了 `packs/zhihu-spyder/http_driver.py`、`vendor/{config,zhihu_crawler}.py`、`adapter.py`、`pack.json`（升到 1.4.1）与 `src/shared/naming.ts`、`src/host/pipeline/stages.ts`、`src/host/jobs/manager.ts`。
    - `zhihu_column` 内容类型 kinds 从 `['article']` 变为 `['answer','article']`；已有专栏任务的旧缓存若为空，重跑即可重新列清单。
- **验证**
    - 真实账号实测该专栏：`column_profile` → `articlesCount=20`；`column_items` 取回 20 条（均 answer，`is_end` 停止）；抽一条 `item_detail` 拿到正文 2819 字符。
    - Python：`test_http_driver_column.py` 7 项通过（含 /items 混合类型与不调用 /articles 的断言）。
    - 宿主：`integration-http-column.test.js` 2 项、`unit-multi-engine-selection` / `unit-naming` / `unit-multi-engine-ui` 共 21 项通过。
- commit: 见 git log --grep '专栏清单改走'

### 2026-12-28 · feat(zhihu): 支持抓取知乎专栏（专栏链接 → 专栏文章合集）

- **改了什么**
    - 任务编辑器「内容类型」新增「知乎专栏（专栏下的全部文章）」；粘贴 `www.zhihu.com/column/<id>`、`zhuanlan.zhihu.com/column/<id>`、`zhuanlan.zhihu.com/<slug>` 链接后自动切到该类型。
    - 专栏任务的识别、清单、正文、分类、排序、成书、EPUB 全链路可用；工作区目录带「的专栏」后缀，默认书名 `<专栏名>的知乎专栏文集`。
    - HTTP 驱动（免 Chrome）与浏览器驱动两条路径都支持专栏；专栏接口 403/401 时仍按既有策略回落。
- **为什么**
    - 用户明确要求增加专栏支持；用户需要把一个专栏的文章按既有流水线整理成书。此前引擎只认作者目标，`profile.resolve` 只支持作者主页。
    - 实现上复用文章详情/正文/评论/成书管线，专栏只解决「目标解析 + 专栏文章清单」两件事。
- **影响面**
    - 动了 `packs/zhihu-spyder/{pack.json,adapter.py,http_driver.py,vendor/config.py,vendor/zhihu_crawler.py}` 与宿主 `src/shared/{contracts,naming,packs}.ts`、`src/host/pipeline/stages.ts`、`src/host/workspace/store.ts`、`src/host/jobs/manager.ts`、`src/web/views/tasks/{task-editor,task-row}.ts`。
    - `ContentSource` 增加 `'column'`，`ContentTypeId` 增加 `'zhihu_column'`（不改雪球已有的 `column` 选项）；旧任务、旧缓存与雪球引擎不受影响。知乎任务的内容类型下拉从 4 项变为 5 项。
- **验证**
    - Python：新增 `packs/zhihu-spyder/tests/test_http_driver_column.py`（`ColumnDriverTest` 3 项 + 销号 4 项）7 项通过。
    - 宿主：新增 `integration-http-column.test.ts`（专栏全链路出 EPUB、已注销账号快速失败）2 项通过；`unit-multi-engine-selection` / `unit-naming` / `unit-multi-engine-ui` / `unit-ui-smoke` 62 项通过。
    - 假知乎服务器新增 `/api/columns/<id>`、`/api/columns/<id>/articles` 路由与 `destroyedAuthor` 410 场景。
- commit: 见 git log --grep '支持抓取知乎专栏'

### 2026-12-28 · fix(zhihu): 已注销账号（410 / 310000）快速失败并明确提示

- **改了什么**
    - HTTP 驱动把 HTTP 410 或响应体 `error.code=310000`（`AccountDestroyError` / `UserRegulateError`）识别为终态，立刻抛出 `AccountDestroyed`，不再重试 3 次、不再回落 SSR。
    - 错误提示改为「该账号已注销，知乎已不提供其历史回答（HTTP 410 / 310000）」，不再误导成「需要签名或登录」。
    - `profile.resolve`、`source.list`、`item.detail` 中该错误都不再触发自动回落浏览器（`fatal=True`）。
- **为什么**
    - 用户用真实账号 `https://www.zhihu.com/people/975e91d7c7a5cdccba09d4176fa71ff7` 实测：`/api/v4/members/<token>`、`/answers`、`/questions` 全部 410 + 310000「该账号已注销」；旧代码把 410 当网络抖动重试 3 次，profile 回落到被 zse-ck 403 的主页，最终报「需要签名或登录」，把已注销说成用户登录态问题。
    - zhihuhelp 的销号抓取原理（读 `/members/<token>/answers`）在当前知乎已失效，因此不新增销号任务类型，只做精确报错。
- **影响面**
    - 只改 `packs/zhihu-spyder/http_driver.py` 与 `adapter.py`；不新增任务类型、不改界面。404/403/429 等既有错误分类不变；`AccountDestroyed` 是 `HttpDriverError` 子类。
- **验证**
    - `test_http_driver_column.py::AccountDestroyedTest` 4 项：410 + 310000 不重试且不回退 SSR；405 无 body 也识别；403 + 310000 也识别。
    - `integration-http-column.test.ts` 第二项：已注销账号任务 `failure`、提示含「已注销」、不含「需要签名或登录」、资料接口只请求 1 次。
    - 真实账号实测（本机 Cookie）：`/api/v4/members/<token>` 与 `/answers` 返回 410/310000。
- commit: 见 git log --grep '已注销账号'

### 2026-12-25 · feat(book): EPUB 按实际体积自动分卷，支持微信读书导入；HTML 保持一整本

- **改了什么**
    - 任务编辑器新增「每卷最大 N MB」字段（默认 0 = 不限，微信读书建议 50）；填写后 EPUB 在打书阶段按真实字节自动分卷，每卷一个 `第N卷/` 目录，不设上限时仍在书根目录、与 HTML 同级同名。
    - HTML 与 Markdown 保持一整本不拆；HTML 图片改为相对 `_assets/` 引用，不再为全部图片构造 base64，两万篇的书不会把内存撑爆。
    - 图片压缩改为分批（默认 1500 张/批）+ 磁盘文件引用：不把整本书几 GB 原图读进 Node，也不会因单进程超时退化回原图；长动图改用 `method=2` 编码，避免 120 帧以上的 GIF 把 libwebp 拖垮。
- **为什么**
    - 用户抓取 `zhihu.com/people/mu-jing-long-28` 赞同合集 22723 篇，担心单本 EPUB 太大无法导入微信读书。实测同一作者原创文集 707 篇已产出 226 MB EPUB；赞同合集当前已抓 12269 篇、正文 59.2 MB、44134 张不同图片原图合计 5.7 GB（含 24.7 MB PNG、17.2 MB GIF），旧流程会一次性把图片装入内存并撞 10 分钟超时退回原图。
    - 用户明确要求：体积上限做成任务内可自定义、默认无上限；HTML 不拆；不改动其本机已有任务配置。
- **影响面**
    - 改了 `src/host/pipeline/volumes.ts`（新增 `planEpubVolumes`）、`emit.ts`、`book/epub-images.ts`、`book/epub.ts`、`book/render.ts`、`shared/contracts.ts`、`host/jobs/manager.ts`、`web/views/tasks/{draft,task-editor}.ts` 与 `packs/zhihu-spyder/imageopt.py`；HTTP 与浏览器两条抓取路径共用同一条成书管线，均生效。
    - `TaskConfig.volumeBytes` 为可选字段，默认 0，旧任务与旧测试配置不用改；既有的「单本最多 N 篇分卷」仍可同时生效。单篇自身超过上限时独占一卷并给出提示，不会丢篇。
    - 原图缓存、Markdown、单文件 HTML 内容不变；旧书用「离线重排版」即可按新上限重新出卷。
- **验证**
    - 真实数据子集实跑（只读复制 300 篇 / 1154 张图 / 149.5 MB 原图，设 50 MB/卷）：压掉 68.4 MB、156 张变小，输出 2 本 EPUB（48 MB + 31.9 MB）、0 校验警告、HTML 1.71 MB 单文件不拆、耗时 107.7s。
    - 新增 `unit-epub-volumes`、`unit-epub-image-batch`、`unit-epub-size-split`、`unit-task-volume-field` 与 Python `test_imageopt`；`node --test` 全量 390 项（366 通过、24 跳过、0 失败），Python 19 + 7 项通过，`check:pacing` / `check:docs` 通过。
- commit: 见 git log --grep 'EPUB 按实际体积自动分卷'

### 2026-12-24 · change(cover): 封面副标题改为两行展示

- **改了什么**
    - 图片封面的副标题由一行「最后更新：… · 归档时间：…」改为两行：「最后更新：…」与「归档时间：…」各占一行，居中排版；字号比例、书名自适应规则不变（两行变高时书名字号会自动缩小以留出空间）。
    - EPUB 文字封面页本来就是两行独立段落，文案与图片封面继续共用同一来源。
- **为什么**
    - 用户要求「副标题换成两行展示」，一行同时放两个时间偏长、可读性不如分两行。
- **影响面**
    - 改了 `src/host/book/cover.ts` 的 `coverSubtitle`、`packs/zhihu-spyder/cover.py` 与 `packs/xueqiu-spyder/vendor/cover.py` 的换行分段排版，以及两处封面单测。协议 `cover.render` 不变，传的是带 `\n` 的字符串；旧引擎包若不处理换行会原样把换行当普通字符，届时可退回文字封面页。
    - 宿主逻辑与前端界面未改，封面合成发生在服务端/引擎包；旧书需重跑或离线重排才会生成新封面。
    - 雪球包图片封面仍受既存 `adapter.py` 多传 `style` 参数问题影响（本轮未动，仍走文字封面兜底）。
- **验证**
    - `unit-cover-subtitle.test.ts` 与 `unit-cover-render.test.ts` 通过；新增「副标题按换行分成两行展示」断言。因本机沙箱禁止 Node 子进程管道 stdio，Python/Pillow 用例在 `node --test` 下自动跳过，已用 `python` 直接调用两个 `cover.py` 实跑并查看生成图：副标题确实为两行「最后更新 / 归档时间」。
    - 全量测试 372 项（345 通过、3 项因并发时序抖动失败、24 跳过），三项重跑 9/9 通过；`tsc --noEmit`、`check:docs`、`check:pacing` 均通过。
- commit: 见 git log --grep '封面副标题改为两行展示'

### 2026-12-24 · fix(xueqiu,ui): 作者资料按目标 UID 校验，修复误识别为登录账号

- **改了什么**
    - 雪球作者资料改为按目标 UID 查询 `/user/show.json?id=<uid>`，并严格校验返回的 `id` 等于目标 UID；不匹配就丢弃，回退到目标作者动态列表里的 `status.user`（同样校验 `id`）。不再使用登录态下会忽略参数的 `user_id=` 查询，也不再从整页 `.user-name` / 标题抓昵称（首页推荐用户和登录账号会混进来）。
    - 资料读取复用已打开的雪球页面，不再每次导航到个人主页（实测偶发导航超时）；拿不到目标本人资料时宁可不返回资料、昵称退回 UID，也不冒充别人。
    - 头像 `profile_image_url` 是逗号分隔的相对地址列表：取第一个原图路径并补全为 `https://xavatar.imedao.com/...`，确保后续封面头像能下载。
    - 前端任务草稿重新识别时：署名还是上一次自动填的昵称（或为空）就更新为新作者，没手改过的书名跟着更新；用户手改过的署名和书名保持不变。
- **为什么**
    - 用户反馈链接 `https://www.xueqiu.com/u/1720252828` 的作者是「自在谷」，但识别结果却是当前登录用户「停手豪」。实测登录态下 `/user/show.json?user_id=1720252828`、`?uid=1720252828` 都返回当前登录账号 `id=4494864719 / screen_name=停手豪`；`/user/show.json?id=1720252828` 才返回目标作者 `id=1720252828 / screen_name=自在谷 / followers_count=17854 / status_count=11400`。
    - 上一条记录里的「作者停手豪（UID 1720252828）」是把登录账号当成了目标作者，特此更正：UID 1720252828 是「自在谷」；「停手豪」是登录账号 UID 4494864719。上次只验证了接口 200 和字段非空，没有校验返回 id 是否属于链接目标，这是漏检原因。
- **影响面**
    - 改了雪球包的 `packs/xueqiu-spyder/vendor/book_crawler.py`（原 skill 副本，本机 skill 原文件未动）与前端 `src/web/views/tasks/draft.ts`；包根 `adapter.py` 本轮未改，知乎引擎与雪球列表抓取语义未动。
    - 需要重建前端并重启雪球引擎加载新资料逻辑；宿主不用重启。已经打开工作台页面的用户需刷新一次页面，才能让草稿里的自动署名/书名按新逻辑更新。
- **验证**
    - 新增 `unit-xueqiu-profile.test.ts`：直接执行真实资料提取 JS，覆盖「按 id 查询命中目标」「资料接口回登录账号时拒绝并回退动态列表」「所有来源都不匹配时不冒充」；并验证 `get_profile` 只接受目标 UID、头像规整为可下载原图地址。
    - 新增 `unit-task-draft-profile.test.ts`：重新识别后自动署名与书名从错误作者更新为正确作者；手改过的署名、书名不被覆盖。
    - 真实接口实测：修复后 `POST /api/tasks/.../recognize` 返回 200，`token=1720252828`、`screenName=自在谷`、`followersCount=17854`、`answersCount=11400`、`avatarUrl=https://xavatar.imedao.com/community/20231/1675378992378-1675378992651.jpeg`；同一时刻登录自检仍返回当前登录账号 `loggedIn=true, name=4494864719`，两者不再混淆。头像地址实测 HTTP 200 `image/jpeg` 90365 字节。
- commit: 见 git log --grep '修复误识别为登录账号'

### 2026-12-24 · fix(xueqiu): 浏览器被关掉后自动重连，修复雪球链接识别报 IndexError

- **改了什么**
    - 雪球引擎复用缓存连接前先检查浏览器是否仍连着、是否还有可用窗口，并读一次本机调试协议的 cookies 确认上下文真的还能用；Chrome 被关掉或连接失效时，关掉旧连接并重新连接（必要时重新拉起 Chrome），不再把 `list index out of range` 抛给界面。
    - 登录态自检与登录入口改用同一套连接检查，不再直接取 `contexts[0]`。登录、链接识别、任务运行的各条命令都走这一处重连逻辑。
- **为什么**
    - 用户新建任务填写雪球用户链接时，界面报「识别失败：list index out of range」。引擎进程从早上起一直复用缓存里的 Playwright 连接，期间 Chrome 被关掉后 `browser.contexts` 变成空列表；识别作者时 `get_profile` 与登录自检的 `_login_cookies` 直接取 `contexts[0]` 触发 `IndexError`。
    - 实测复现：对旧引擎进程发 `profile.resolve`（目标为用户的雪球主页链接）与 `auth.status`，两者 traceback 均指向 `contexts[0]` 的 `IndexError: list index out of range`。
    - 修复过程中实测发现：Chrome 正常关闭后 `is_connected()` / `contexts` 可能还来不及更新，只看这两个值会漏判，随后 `cookies()` 报 `Target page, context or browser has been closed`；因此存活检查必须实际读一次上下文。
- **影响面**
    - 仅改雪球引擎包根目录的 `packs/xueqiu-spyder/adapter.py`；`vendor/` 下的 skill 副本未改，抓取语义不变。雪球只有浏览器驱动（无 HTTP 驱动），知乎的浏览器/HTTP 路径均未动。
    - 宿主与前端无需改动；已在运行的旧引擎进程需要重启一次才会加载新适配器，之后即使再关掉雪球专用 Chrome，再次识别或自检也会自动重连。
- **验证**
    - 新增回归测试 `unit-xueqiu-reconnect.test.ts`：模拟缓存的浏览器已断开、连接还在但 `contexts` 为空、`contexts` 非空但上下文已关闭三种情况，`profile.resolve` 与 `auth.status` 均自动重连成功、只新建一次连接且复用它。
    - 真实站点实测：旧引擎对 `https://www.xueqiu.com/u/1720252828` 返回 `INTERNAL list index out of range`；加载修复后的新引擎首次识别返回 200，作者「停手豪」（UID 1720252828）。
    - 同进程重连实测：识别成功后关掉雪球专用 Chrome，再向同一个引擎进程（pid 56960）发识别，3.6 秒内自动拉起 Chrome 并返回 200；紧接着登录自检返回 200（27ms）。引擎日志出现「浏览器连接已断开，正在重新连接…」，宿主无需重启。
- commit: 见 git log --grep '修复雪球链接识别'

### 2026-12-23 · fix(jobs,ui): 重启后保留上次运行结果；任务状态、主按钮与运行提示更清楚

- **改了什么**
    - 每次运行把终态、结果摘要、阶段耗时与结束时间落到数据目录 `task-runs.json`，重启后自动恢复：已完成 / 部分完成 / 失败 / 已取消 / 已中断不再整屏显示「未开始」。上次退出时仍为 `running` 的任务转成「已中断」，提示「已缓存 N 篇，缓存保留，可继续增量更新」；关闭工作台会等正在跑的任务收尾并落盘（最多等 4 秒）。
    - 老版本没有运行快照的任务在启动时只读扫描输出目录回填：有成书记录（`builds.json`）算已完成并恢复篇数/卷数/起止时间；只有缓存没有成书记录算未完成并说明已缓存篇数；真正没跑过的保持未开始。
    - 任务行主按钮按历史区分：没跑过是「开始」，跑过默认是「增量更新」（配置为全量/强制/离线时分别显示「全量重抓 / 重新抓取 / 重新排版」，不误导）。完成摘要带「今天/昨天/日期」时间；没跑过或没有阶段快照的任务不再占一排灰色「未开始」阶段标签。
    - 顶栏运行提示由「运行中：裸链接」改成可点回任务页的胶囊：单个任务显示「正在增量更新《书名》 · 取正文 45%」，多个任务列出书名；悬停看当前消息。卡片头由「有 N 个任务在运行 / 空闲」改成运行中 / 已完成 / 部分完成 / 失败 / 未完成 / 未开始分类计数。
    - 切换到新的应用数据目录时会连同运行快照一起预写过去；删除任务同步清理对应快照。
- **为什么**
    - 用户反馈：重启后任务管理面板所有任务都是未开始，之前跑过的任务和只是新建没跑过的无法区分；且已跑过的再次运行是增量更新，界面要体现这种情况；红框的顶栏运行提示与卡片头运行数量展示需要优化。
- **影响面**
    - `TaskRuntime` 新增可选 `mode`，`TaskStatus` 新增 `interrupted`；旧 `tasks.json`、旧运行快照与旧工作区缓存全部兼容，无需手工迁移；首次升级启动回填时只读输出目录，不改用户产物。
    - 仅改宿主任务管理与前端任务/顶栏界面；抓取引擎包未动，HTTP 与浏览器两条抓取路径行为不变（增量续爬逻辑本身未改，只把运行方式显示出来）。需要重启工作台加载新宿主并刷新页面加载新前端资源。
- **验证**
    - `node scripts/build.mjs`（含 TypeScript 类型检查）、`node scripts/check-pacing.mjs`、`node scripts/check-doc-claims.mjs` 通过；全量测试 324 项：304 通过、20 跳过（既有环境缺 Python 权限 / Pillow 用例）、0 失败（Node 24.13）。
    - 新增 `unit-task-run-history`（4 项）：真实跑完后跨重启恢复终态/结果/总时长/各阶段耗时；running 快照重启转 interrupted 且提示已缓存篇数；老数据从 `builds.json` / `source.json` / 条目缓存回填已完成、未完成、未开始；关闭工作台等运行中任务收尾并以 interrupted 落盘，重开后不残留 running、阶段不标红。新增 `unit-task-presentation`（6 项）覆盖主按钮文案、顶栏单/多任务提示与卡片头分类计数；`unit-ui-smoke` 新增重启后已完成/已中断/未开始三种行的状态、时间、按钮、阶段条显示与极快失败时总览刷新。
    - 用真实用户数据的临时副本验证（只读真实输出目录，不改用户产物）：22 个任务启动回填耗时 128ms，恢复为「已完成 20 · 未完成 1 · 未开始 1」——`观察者毛豆的知乎赞同合集` 显示「已中断：已缓存 3143 篇，缓存保留，可继续更新」，刚新建没跑过的 `走走的知乎文集` 仍是「未开始」；临时实例 `GET /api/tasks` 复核同样为 `success 20 / interrupted 1 / idle 1`。
    - commit: 见 git log --grep 'fix(jobs,ui): 重启后保留上次运行结果'

### 2026-12-23 · fix(ui,jobs): 阶段条跨整行不换行；除重挪到抓评论之前，省掉重复内容的评论请求

- **改了什么**
    - 任务行的阶段条从左侧文字列挪到整张卡片底部、跨满两列：14 个阶段节点在 1844px 宽度下原本能排一行，却因被右侧按钮列挤窄而折成两行；现在一行放得下就不换行，窄窗口才按可用宽度预留行数。
    - 流水线顺序改为「取正文 → 除重 → 抓评论」，除重只依赖正文，所以重复条目不再触发评论区抓取；评论阶段并发改为跟随设置（不再写死 1）。
    - 正文/评论阶段里引擎吐出的「图片 1/5」等篇内进度只更新文案，不再覆盖阶段自己的「第几篇 / 共几篇」，进度条不会往回跳。
    - 适配器记住一次 HTTP 评论接口不可用（auto+cookie 但没配签名器），后续评论直接走浏览器模式，不再每篇刷一条回落 warn。
- **为什么**
    - 用户附图：阶段条明明一行放得下却折成两行；并追问「抓正文和抓评论应该分成两步吗？没做测试同时抓评论，你想想应该是怎么个流程」。
    - 结论是**保留两步**：引擎单工作线程串行，合并成一步不会变快，反而丢掉耗时归因；两步还让正文先逐篇落盘，评论这一大头中途取消后下次只补评论。真正的浪费在顺序——除重排在评论之后，白抓了即将丢弃的重复内容的评论（含楼中楼）。
- **影响面**
    - 阶段标签顺序改为 `除重` 在 `抓评论` 之前，其余阶段与成书语义不变；HTTP 与浏览器两条抓取路径都受益于除重前置，适配器那条回落日志优化也同时作用于两条路径（包内 `adapter.py` 改动，`vendor/` 与独立命令行技能未改）。
    - 评论并发跟随 `detailConcurrency`，但引擎当前仍是单工作线程串行命令，**今天不会因此变快**；等引擎工作池化后才会生效。
    - 需要重启工作台加载新宿主与新阶段条样式；已有缓存不受影响。
- **验证**
    - `node scripts/build.mjs`、`node scripts/check-pacing.mjs`、TypeScript 类型检查通过；全量测试 300 项：280 通过、20 跳过、0 失败（Node 24）。
    - `integration-pipeline` 断言除重阶段排在评论前、12 条样例（含 1 条重复且带评论数）只发出 11 次 `comments.fetch`；`unit-task-layout` 断言阶段条跨满整行；新增 `unit-stage-progress` 断言篇内进度不覆盖阶段篇数。
    - commit: 见 git log --grep 'fix(ui,jobs): 阶段条跨整行不换行'

### 2026-12-22 · perf(book): EPUB 图片去重并按高画质重编码，体积最多减约八成

- **改了什么**
   - 打 EPUB 前先按图片字节去重：知乎同一张图常挂多个 URL，过去会因文件名不同而整份重复进包。
   - 包根新增 `imageopt.py`，宿主在打书前批量调用一次：静态图长边封顶 1800px，无透明通道的 PNG/JPEG/BMP 转成 4:4:4、质量 90 的 JPEG；有透明通道的图与动图用 WebP（质量 88/84，动图保留每帧时长与循环）。只有在结果确实变小时才替换，失败或 Pillow 不可用时逐图回退原图。
   - 图片引用改成按最终字节哈希命名，封面页与正文 XHTML 一起跟随新文件名；ZIP 层仍只在 deflate 真能变小时压缩。
- **为什么**
   - 用户要求「不损失现有阅读体验基础上压缩到极限」。实测最大几本书 99% 的体积都是正文图片，其中大量是同一张图的重复副本、超大 PNG，以及把动图/GIF 原样塞进书里。
   - 原图缓存、Markdown、多页 HTML 与单文件版保持原样；只压缩 EPUB 里真正被用到的图片，所以目录、正文、评论、封面与阅读顺序都不变。
- **影响面**
   - HTTP 与浏览器两条抓取路径共用同一条 EPUB 打包路径，二者都生效；`packs/zhihu-spyder` 包版本升到 1.3.1，`vendor/` 未改，独立命令行技能未改。
   - 新增宿主/ZIP 自检覆盖：`cover.xhtml` 不再写死 `cover.jpg` / `avatar.jpg`，压缩后的图片名也能通过包内引用检查；旧书可用「离线重排版」直接换新 EPUB，不需要重抓。图片参数写死为高画质档，不新增界面选项，用户仍是一键出书。
   - 需要重启工作台加载新宿主与包清单；Pillow 缺失时只做去重、照常出书。
- **验证**
   - `node scripts/build.mjs` 与全量 `node --test` 通过：281 项，261 通过、20 跳过、0 失败；新增 `unit-epub-image-opt`（去重、PNG→JPEG、GIF→WebP）与 `unit-zip-epub` 动态封面文件名用例通过；EPUB 结构自检均为 0 警告。
   - 用真实缓存复制到临时目录离线重排，未改动用户现有产物：`一盘脆哨的赞同` 345 篇从 185.1MB 降到 98.5MB（-46.8%，只去重时 141.4MB），`韩立` 533 篇从 132.5MB 降到 28.7MB（-78.3%，只去重时 75.3MB），两本均 0 警告。
   - commit: 见 git log --grep 'perf(book): EPUB 图片去重并按高画质重编码'

### 2026-12-22 · fix(book): 连载与专栏按标题叙述顺序成组，热度不再打散章节

- **改了什么**
  - 新增通用系列规划 `src/host/book/series.ts`：标题里的引子/序章排最前，回/章/部等序号按阿拉伯数字或中文数字（十/百/千/万）升序；无序号文章才用发表时间升序兜底。系列/专栏内部不再套用「评论数→赞同数」等任务排序，普通主题照旧按任务排序。
  - 知乎文章详情自带的专栏归属（`column`）现在贯穿两条抓取路径：HTTP 的 SSR 详情与列表归一化、浏览器的 API/SSR 归一化都提取 `{id, title, url?, articlesCount?}`，由适配器映射成 camelCase 的可选 `ItemRecord.column`。同一知乎专栏的文章 ≥ 3 篇即作为系列成组（目录名去掉《》）；不足 3 篇的短专栏与回答不靠它成组。标题已属于另一个成组系列的篇目不会被大专栏吞并。
  - 对标题只写「第二章：…」、本身又没挂上专栏的缺号篇：只有当某组连续的标题序号恰好只缺这个号、且认领候选唯一时才补入；已成组的系列只补内部缺号，不向组外延伸。普通词语里的「之」后接非序号词（如「水之两重令」）不再误判成册号。
  - 分类算法版本升到 10，自动分类缓存自动失效重算；**没有改主题关键词、规则或任何针对单个作者的分类特判**，规则只使用跨作者的标题/专栏结构证据。
- **为什么**
  - 用户附图一：实际爬取的系列文章顺序是「第一、二、三、十三、十五、十六、四…回」，因为分类阶段虽按册号排过，后面的排序阶段又用评论/点赞重排，把连载拆散。现在系列内部固定叙述顺序。
  - 用户附图二：专栏《森林之心》的篇章只有前两篇标题带专栏名，其余只写「第六章：…」甚至完全没有专栏数据，旧实现只认出书名号前缀，篇目散在热点主题里；用户要求系列按标题顺序、专栏同样按系列处理并保留叙述顺序。知乎实测详情 SSR 可给出 `column`（《森林之心》7 篇、16 回的专栏 16 篇），但第四章实测 `hasColumn=false`，故加了保守的唯一缺号补全。
- **影响面**
  - `src/shared/contracts.ts` 新增可选 `ItemColumn`（`ItemRecord.column` / `ItemRef.column`）；`zhihu-spyder` 包升到 1.3.0。没有该字段的旧缓存、旧引擎包与普通回答完全按旧行为；PACK、设计文档与交接已同步。
  - 旧缓存即使没有 `column`，只要标题有明确书名号前缀与章回号（例如前两篇已点出系列名、后续只写第 N 章）也能按通用规则成组。旧自动分类缓存因版本变化会在下次重跑或离线重排时自动重算，无需重新下载正文。
  - 只需重启工作台加载新宿主与新引擎包；想让后续抓取也用专栏归属成组，文章详情需由 1.3.0 引擎重新抓取或新抓，已有标题可识别的连载离线重排即生效。
- **验证**
  - `node scripts/build.mjs`、`node scripts/check-pacing.mjs` 通过。
  - 全量 Node 测试：275 项，255 通过、20 跳过、0 失败。新增 `unit-series-column`（强调/歧义/缺号/专栏成组、热度不重排、回答不继承）与 `unit-zhihu-column`（HTTP SSR 与浏览器归一化、适配器透传、缺字段兼容）。
  - 用工作台真实缓存（29 篇文章、167 条内容）离线重算验证：「楼层的另一边」16 篇严格为第一回→第十六回；「森林之心」8 篇严格为引子→第一章→…→第七章，包含实测无专栏元数据的第四章。另用旧版无 `column` 的原始缓存验证仅靠标题也能得到同样顺序。
  - 真实 HTTP 详情实测第二章、第三章、第六章返回 `column.title=《森林之心》`，`hasColumn=false` 的第四章返回无专栏，仍由唯一缺号规则补到叙述位置。另把真实缓存复制到临时目录跑完整离线出书：166 篇 / 1 卷成功、0 警告，Markdown 目录、HTML 与 EPUB 都含按叙述顺序的「森林之心」8 篇与「楼层的另一边」16 篇；未向用户现有产物目录写入重排结果。
  - commit: 见 git log --grep 'fix(book): 连载与专栏按标题叙述顺序成组'

### 2026-12-22 · fix(classify): 标题优先、正文降权，按通识语义校准主题规则

- **改了什么**
  - 分类算法升级到 9、规则升级到 6：支持 `titleOnly`（只给标题加分的领域词）；正文权重 `bodyWeight` 降为 0.3，同一关键词在正文最多计 `bodyKeywordCap=2` 次，不再靠长回答里反复提及或堆词抢主题。
  - 新增正文单独门槛 `bodyOnlyMinScore=14`：标题完全零信号时，只靠稀疏正文热词不再硬归类。标题已有信号则不受这个门槛影响；最高分差门槛 `minMargin` 调为 0.75。
  - 规则改为通识词表：补充短线交易/投资、宏观财经、学科与学历、职场管理、自然科学、历史朝代与人物、二次元/游戏等**通用**领域词；去掉或收窄会导致误归的裸词与宽泛句式，例如「执行 / 继承 / 音乐 / 推荐 / 关注 / 框架 / 函数」以及「任意书名号都算影视」。
  - 平台词只以平台名、限流、创作中心等机制词为主；历史人物/作品名、消费电子只作标题线索，不再凭正文顺带提到「代码 / 电脑 / 战争」等给整篇定性。
  - 同步更新规则说明、设计文档和测试：保留原有回归样例，新增 36 条跨领域通识题、易混词、正文饱和计数、标题专属词和正文门槛测试。`classifySignature` 纳入新字段，旧自动分类缓存会自动失效并重算；旧版单本 `_classify_rules.json` 缺新字段时按兼容默认值运行。
- **为什么**
  - 用户反馈赞同合集里「交易到底需要不需要盘感？」「为什么所有人都在告诉我好好学习？」都被归入「编程」。实测根因：前者标题没有任何规则命中，正文只出现一次「代码」就得了 4.8 分；后者标题没有「学习」信号，正文提到的「编程 / 代码 / 程序员」贡献 52.1 分，压过教育维度。两篇都不是在讲编程。
  - 用户进一步明确：要的是**所有文章**的分类准确，不是针对这位作者或这两个标题做特判。抽查发现既有规则还常把正文顺带词、普通书籍/音乐、新闻里的「继承 / 执行」等误归到别的主题；因此改为标题主证据 + 正文有界辅助，并只用跨作者通用词表修正，不用单个用户的口语短语堆规则。
- **影响面**
  - 分类打分与 `rules/classify-rules.json`；分类明细、缓存签名随算法/规则版本更新。离线重排或下次普通重跑会自动重分类，无需重新抓取正文。
  - 有些以前靠正文零散词硬归类的文章现在会进入「其他」，这是有意优先保证归类准确；标题明确的文章不受影响。普通书籍、译本不因有书名号被强塞进影视。
- **验证**
  - `node scripts/build.mjs` 通过；`node scripts/check-pacing.mjs` 通过。
  - 全量 `node --test --test-isolation=none --test-concurrency=1 "dist/tests/*.test.js"`：259 项，239 通过、20 跳过（既有沙箱跳过的 Python 管道类）、0 失败。
  - 用真实抓取缓存对 12 个作者/赞同文集共 2699 篇文章全量跑通当前规则，并按低置信度结果抽样复核；这不是 100% 准确率声明，但校验了改动不依赖单个作者，且修掉了「普通书籍被书名号送进影视」「继承记忆 / 提升执行力被判法律」等通识错例。
  - 实际对赞同合集做离线重排：345 篇 / 17 个主题、12.3 秒完成（缓存读取与渲染，无联网请求）。「交易到底需要不需要盘感？」现归「投资」，「为什么所有人都在告诉我好好学习？」现归「教育」；「编程」目录及这两篇旧位置均已消失。
  - commit: 见 git log --grep 'fix(classify): 标题优先、正文降权'

### 2026-12-22 · perf(zhihu): 图片并发下载与连接复用，并让统计看清图片耗时

- **改了什么**
  - HTTP 抓取（免 Chrome）复用连接：同一线程对同一站点/图片 CDN 的后续请求不再每次重新握手；
    服务器返回 `Connection: close` 或中途断开时丢弃连接并重连一次，重定向继续跟随（跳转后不带旧签名）；
    配置了系统/环境代理的机器沿用原来的 urllib 路径，行为不变。
  - 设置页既有的「图片并发」（默认 4，可调 1）真正生效：一篇正文的图片按 URL 去重后，
    最多同时下载 4 张（上限 8；调成 1 即回到逐张）。只有 HTTP 抓取路径启用；浏览器路径仍逐张串行。
  - 图片文件名由 `img-<条目ID>-<序号>` 改为按图片 URL 哈希（`img-<hash16>`）：
    同一张图被多篇正文引用时只下载、只存一份；已归档条目的旧文件名继续可用，不影响离线重排版。
  - 运行统计新增按类别归因（列表 / 正文 / 图片 / 评论 / 资料 / 翻页等待 / 其他），结束日志会印出
    「请求 N 条（列表 … · 正文 … · 图片 …）」「请求耗时 T s（…）」；翻页等待不再算成 HTTP 请求。
- **为什么**
  - 用户问：「抓取功能还是太慢，埋点是否有用？还能怎么做提升抓取速度而不影响账户使用？」
  - 2026-12-22 11:59 用账号真实抓一份赞同合集（345 篇，新抓，16m01s / 961s）后，用产物文件时间逐条对账：
    - 列清单 231s：列表请求约 131s + 翻页等待 100s（244 页）；
    - 取正文 720s：147 篇含图、共 1815 张原图 192MB；同一篇相邻图片写入间隔合计 491s，
      加上每篇首图耗时约 44s，图片下载约 **535s（占整轮 56%）**；正文 HTML 请求约 174s；本地解析/写入约 11s；
    - 旧埋点那条「请求 834 条 · 睡眠 100.0s · 请求耗时 305.5s」把 243 次翻页等待混进请求数，
      又完全没记 1815 次图片下载，所以留下 555s 对不上账，看起来像「不知道慢在哪」。
  - 提速不改账号侧请求节奏：不提高列表/正文的请求频率，也不动 `detailConcurrency`；
    只把原本串行的图片 CDN 下载并行、复用 TLS 连接、去掉同一 URL 的重复下载。
- **影响面**
  - HTTP 驱动的传输层、图片下载与图片命名；浏览器驱动仅共用新的 URL 哈希命名，下载仍串行。
  - 运行统计契约只增可选字段 `kind` 与 `byKind`：缺 `kind` 的旧包按「其他」计，旧宿主忽略新字段，
    旧日志/旧包不上报时数值保持 0；`requests`/`byStatus` 不再包含翻页等待（此前会把等待当请求）。
  - 已归档缓存里的旧图片文件名原样保留；重抓后不再引用的旧文件由既有收尾清理删除。无需数据迁移。
  - 需重启工作台让新引擎包与新宿主统计生效。
- **验证**
  - `node scripts/check-pacing.mjs` 通过；`node scripts/build.mjs` 通过（TypeScript 编译无错）。
  - 全量 `node --test --test-isolation=none --test-concurrency=1 dist/tests/*.test.js`：
    248 项，228 通过、20 跳过、0 失败（20 项跳过均为沙箱内 Node 管道启动 Python 的既有类别）。
  - 新增 2 项用例用继承 stdio 实跑通过：同一线程连续 3 次请求只建 1 条连接；
    4 个图片 URL 并发 4 为 158ms vs 串行 612ms（约 3.9 倍），
    重复 URL 只发 4 次请求、跨条目引用 2 张全部命中缓存（0 次新请求）、仅落 4 个文件。
  - 另手工验证：403 不重试直接抛 `SignatureRequired`；重定向/404/`Connection: close` 正常；`Sink.stats` 携带 `kind`。
  - 图片并发基准只验证了传输层收益；**尚未再用真实账号跑一整轮确认端到端墙钟**（避免为测速多打账号请求）。
  - commit: 见 git log --grep 'perf(zhihu): 图片并发下载与连接复用'

### 2026-12-22 · feat(zhihu): 支持抓取用户赞同过的回答与文章

- **改了什么**
  - 任务的「内容类型」新增「赞同（用户赞同过的回答 / 文章）」；默认「文集」与老任务不变。
    选赞同后默认书名是 `<昵称>的知乎赞同合集`，产物写到独立的 `<昵称>的赞同/`，
    清单缓存是混合的 `_store/lists/liked.json`，不覆盖同一作者的原创文集与增量记录。
  - 抓取目标用户赞同过的**回答 + 专栏文章**（混合活动流）：只认 `MEMBER_VOTEUP_ANSWER` /
    `MEMBER_VOTEUP_ARTICLE`，发布/关注/赞同想法等其他动态计数跳过；按原内容 id 去重。
    单篇类型仍是回答或文章，沿用分类/排序/除重/成书；正文与 Markdown 元信息显示**原作者**，
    评论区的「答主本人」也按原作者身份判断。发表时间、赞同数取原文自身，不是点赞动作时间。
  - HTTP + Cookie 与浏览器两条驱动都实现赞同列表；HTTP 遇签名/登录拦截在 auto 模式回落浏览器，
    强制 HTTP 时明确报错。浏览器页面内取数改为回传 JSON 原文、在 Python 侧解析，
    因为实测回答/问题 id 超过 JS 安全整数上限（19 位），页面内 `JSON.parse` 会舍入成错 id。
- **为什么**
  - 用户需求：「知乎爬取现在只爬回答和文章，增加该用户点赞内容的爬取」，审阅确认做成独立内容类型、
    只含回答+文章、单独目录与赞同合集书名。
  - 2026-12-22 登录态实测：猜的 `/api/v4/members/<token>/likes`、`/voted` 等均为 404；
    真正承载入口是活动流 `/api/v3/moments/<token>/activities`（分页 `paging.next` / `is_end`）。
    本人赞同可能标「仅自己可见」，别人只能看到公开赞同；空清单不能伪装成抓全，失败提示会说明可能原因。
- **影响面**
  - 契约新增可选字段：`ContentSource`、`TaskConfig.source`、`ItemRecord.source`、
    `ItemRef.author/authorToken`、`SourceState.source`；旧任务/旧缓存缺省按 `authored`。
  - 引擎包 `zhihu-spyder` 升到 1.2.0，`pack.json` 与 `hello` 声明 `author_liked`；
    HTTP 在包根 `http_driver.py`，浏览器在 `vendor/zhihu_crawler.py` 与 `vendor/liked.py`，同步更新演示引擎。
  - `vendor/session.py` 的浏览器接口响应不再在页面内 `JSON.parse`，改由 Python 解析（所有浏览器接口受益，结果等价且大整数不丢精度）。
  - 无需数据迁移；旧用户需重启/刷新并重新构建界面后生效。取消赞同不会从已有归档里删除旧条目；
    默认仍不抓评论；分类、排序、EPUB 轴未改。
- **验证**
  - 新增/扩展测试：`unit-naming`（赞同类型、来源区分、书名）、`unit-liked-task`（旧任务缺省与来源校验）、
    `unit-ui-smoke`（可选赞同、自动书名、保存 `source=liked`）、`integration-liked-pipeline`（演示引擎端到端：混合清单/原作者/独立目录/不覆盖原创/离线重排）、
    `unit-zhihu-liked`（回答/文章归一化、过滤与计数、HTTP/浏览器分页与去重、浏览器大整数 id 不丢精度、适配器分流与增量）、
    `integration-http-liked`（真实引擎包 HTTP 全链路：能力声明→活动流分页→详情→原作者→EPUB）。
  - 全量 `node --test`：245 项，225 通过、20 项跳过、0 失败；20 项跳过均为仓库原有的沙箱内 Python 管道子进程用例，
    本次新增 Python 用例改用继承 stdio 全部实跑。`check-pacing` 通过。
  - 真实小规模实抓（不进入真实工作区，临时目录已清理）：`shi-san-42-49` 公开赞同第一页取到 3 条
    （赞同回答 2 / 赞同文章 1，跳过其他动态 4 条）；3 篇正文全部抓到，原作者为原文作者（成为远坂凛 2 篇、更深一度思考 1 篇），
    输出 `拾叁的赞同/拾叁的知乎赞同合集.epub`，EPUB 自检无问题，Markdown 3 篇均可见「原作者」。
  - commit: 见 git log --grep 'feat(zhihu): 支持抓取用户赞同过的回答与文章'

### 2026-12-22 · feat(cover): 封面副标题同时显示最后更新与归档时间

- **改了什么**
  - 图片封面副标题由单一时间改为一行：
    `最后更新：2026-10-15 09:00 · 归档时间：2026-12-22 10:56`。
    「最后更新」取已收录内容的最新发表时间；「归档时间」是本次成书时间。
    没有内容时间时显示 `—`，不再省略「最后更新」。
  - 联网引擎合成、离线本机重排共用同一份副标题文案；没有封面图时的 EPUB 文字封面页也同步改成两行：
    `最后更新：…`、`归档时间：…`。
  - 归档时间改记本机时间；此前写入的是 UTC，在中国时区会比实际早八小时。
- **为什么**
  - 用户要求：「封面副标题改为最后更新时间和归档时间，文案由你来定。」
  - 原封面只写最新一篇的发表时间，看不到这份归档是什么时候做的；而归档时间原本是 UTC，
    直接拿上封面会显示成八小时前，所以一并改成本机时间。
- **影响面**
  - `cover.render` 协议不变，`cover.py` 只改说明与命令行帮助，排版逻辑未动。
  - 旧书需重跑（可用离线重排）才会生成新封面；已有头像才合成图片，否则重建文字封面页。
  - `BookMeta.archivedAt` 的格式不变，值改为本机时间；封面之外的目录、前言等归档时间显示也随之变准。
  - 无需数据迁移。
- **验证**
  - 新增 `unit-cover-subtitle` 五项全部通过（启用 Python + Pillow 实跑）：文字封面页两项、
    引擎传参一项、离线重排实际生成 JPEG 并与期望副标题逐字节比对一项、归档时间本机时区一项。
  - 人工看渲染样图：1200×1725，副标题 34px、单行完整可读。
  - 全量 `node --test`：235 项，228 通过、7 失败；失败均在本次未触及的既有用例
    （Windows 子进程输出 CRLF 4 项、既有 `unit-cover-render` 2 项、pacer 测试桩 1 项），
    新增五项全绿。
  - commit: 见 git log --grep 'feat(cover): 封面副标题同时显示最后更新与归档时间'

### 2026-12-14 · fix(ui): 新任务排列表最前、每个节点显示耗时、提示条不再压住抽屉按钮

- **改了什么**
  - 任务列表按创建时间倒序：新建的在最前，旧任务依次往后。老清单里没有时间戳的任务
    保持原相对顺序、排在新任务之后；编辑旧任务不会让它跳到最前。
  - 每个阶段标签上钉住耗时：结束显示实际值、跑动中显示实时值、跳过的阶段显示「跳过」。
    一秒以内显示毫秒，收尾这种几十毫秒的阶段不再显示成「0s」。
  - 任务行跑完后，说明文字改为本轮运行摘要（`完成：N 篇 / M 卷`），并显示本轮总用时；
    不再挂着最后一个阶段的「耗时」。
  - 阶段条抽成共用组件（`src/web/components/stagestrip.ts`），任务行与日志页共用，
    标签顺序改为真正执行顺序（做封面在写 Markdown 之前）。
  - 提示条（toast）从右下角移到顶部居中，并 `pointer-events: none`：
    即使与抽屉重叠也绝不挡点击。
  - 单测 DOM 桩的 `append` 改为和真实 DOM 一致的「移动」语义，避免同一节点被数两遍。
- **为什么**
  - 用户反馈三条：任务越攒越多，新任务排在最后，每次都得拉滚动条；
    一轮跑完只剩「收尾 耗时 0 秒」，前面每个节点用了多久看不见；
    识别后弹出的提示正好压住抽屉底部的「识别链接 / 保存 / 取消」。
  - 根因：耗时只写进每个阶段的 `progress.message`，下一个阶段一开始就把它覆盖，
    跑完只剩最后一条；且按秒保留一位小数，几十毫秒被四舍五入成 `0s`。
- **影响面**
  - 契约新增可选字段：`TaskConfig.createdAt`、`TaskRuntime.stages`、
    `RunProgress.startedAt` / `elapsedMs`。老任务、老客户端不传也不会炸。
  - 列表顺序由服务端 `TaskManager.list()` 决定（新在前）；`tasks.json` 内部仍是插入顺序。
  - 无需数据迁移；界面需重新构建后刷新页面。
- **验证**
  - 三轮红→绿（每轮先退回旧行为看断言红，再恢复实现）：
    `unit-task-order`（新建排最前、旧任务不补时间戳、重启后顺序不变、落盘含 createdAt）；
    `unit-stage-timing`（成功/可选失败/失败都带 `elapsedMs`；睡眠 30ms 的阶段 ≥ 25ms）；
    `unit-toast-position`（顶部定位、无 bottom、`pointer-events: none`、`z-index > 60`）；
    `unit-ui-smoke`（阶段标签显示 `4ms` / `1.5s` / `1m23s`、总用时、新任务第一行、日志页也带耗时）。
  - 全量 `node --test`：157 项，143 通过、0 失败、14 跳过。
    跳过项均因本机沙箱起不来 Python（`spawnSync py EPERM`）；
    `integration-pipeline` 里新增的「`runtime.stages` 每个阶段都有 elapsedMs」断言也在跳过之列，
    需在有 Python 的环境补验。
  - 手动待验收：`pnpm start` 后看任务页顺序/阶段耗时、日志页阶段条、识别后的提示条位置。
  - commit: 见 git log --grep 'fix(ui): 新任务排列表最前'

### 2026-12-14 · refactor(build): 移除 Electron 桌面外壳与打包工具链

- **改了什么**
  - 删除整个 `desktop/`：`main.cjs`（Electron 外壳）、`dev.cjs`（开发模式）、
    `electron-builder.yml`、`build/`（ico / icns / 多尺寸 png）。
  - `package.json` 去掉 `electron`、`electron-builder` 依赖，以及 `desktop`、`pack:win`、
    `pack:mac`、`pack:desktop`、`prepack:*`、`icons` 脚本。
  - 删除 `scripts/pack-guard.mjs`、`scripts/make-icns.mjs`；`scripts/make-icons.py`
    收窄重写为 `scripts/make-favicon.py`（只产 96px 页签图标），产物移到 `src/web/favicon.png`
    （构建时拷进 `dist/web/`），脚本名改为 `pnpm run favicon`。
  - 入口去掉 `--desktop` 参数与「等 stdin 关闭再退出」的逻辑；`ServerOptions` / `ApiDeps` /
    `ServerInfo` 去掉 `desktop` 字段，`integration-api`、`unit-ui-smoke` 同步。
  - `unit-icons` 测试改为 `unit-favicon`（只校验页签图标：源图尺寸 + 构建产物 + index.html 引用）。
  - 文档：README 删掉「方式 B：桌面外壳」与 Electron 相关 FAQ；`docs/design-notes.md`
    的跨平台表不再提 dmg/AppImage，未验证项改为「公网部署尚无鉴权」。
- **为什么**
  - 工具本身就是「Node 起 HTTP 服务 + 浏览器访问」的 Web 应用，Electron 外壳只是可选包装；
    最终要 web 化部署到自有域名，继续维护桌面打包链只会增加约 100MB 的 Electron 下载、
    asar / 图标 / 安装器等与目标无关的负担。
  - 图标在原方案里服务 exe 与 dmg（ico / icns），Web 只需要页签图标一张 PNG；
    保留整套打包图标会让 `desktop/build` 成为唯一还依赖 Electron 概念的目录。
- **影响面**
  - **移除命令**：`pnpm run desktop`、`pnpm run pack:win` / `pack:mac` / `pack:desktop`；
    `pnpm run icons` 改名为 `pnpm run favicon`（需要 Python + Pillow，已入仓的 PNG 不受影响）。
  - **移除参数**：`--desktop`；服务不再通过关闭 stdin 通知退出（`SIGINT` / `SIGTERM` 照旧）。
  - **API**：`GET /api/info` 不再返回 `desktop` 字段（界面本来就没用到）。
  - 数据目录、任务与产物格式、抓取流水线均不变；`pnpm-lock.yaml` 无需改动
    （它本来就只有 `typescript` / `@types/node` 两个开发依赖）。
- **验证**
  - `node scripts/build.mjs` 通过，`dist/web/favicon.png` 存在；
  - `node --test` 126 项全绿（原 128 项，图标测试从 4 项并为 2 项）；
  - 手动：`pnpm start` 打开页面，页签图标正常、五个页面可切换。
  - commit: 见 git log --grep 'refactor(build): 移除 Electron'

### 2026-12-11 · fix(build): 解掉 pnpm 12 的最小发布时长策略导致的安装/打包失败

- **改了什么**
  - `.npmrc` 增加 `minimum-release-age-exclude[] = @types/node`，`pnpm install` 与
    `pnpm run pack:win` 不再被 `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` 中断。
  - 新增 `scripts/pack-guard.mjs`，挂到 `prepack:win` / `prepack:mac` / `prepack:desktop`：
    打包前检查 electron-builder、Electron 二进制、`dist/`，缺什么就打印「补什么命令」。
- **为什么**
  - pnpm 12 默认拒绝安装「发布不满 24 小时」的包。锁文件里的 `@types/node@22.20.8`
    发布时间在 cutoff 之内，于是**连 `pnpm run` 前的自动校验安装都会失败**，
    后续 `electron-builder` 因为 `.bin` 没链接而报「不是内部或外部命令」——
    两个报错其实是同一个根因。
  - 修法取「精准豁免」而不是关掉策略：`@types/node` 是纯类型开发依赖，不进运行期、
    不执行代码；其余包继续受 24 小时保护。键名与取值核对过 pnpm 自身源码
    （`minimum-release-age-exclude`，类型 `[String, Array]`，`key[]` 表示数组）。
- **影响面**
  - 不改依赖版本，不改锁文件格式；`pnpm-lock.yaml` 仍需一次 `pnpm install` 才能把
    `electron` / `electron-builder` 记进 importer。
  - `pack-guard` 只是前置检查，不改变打包参数；它失败时 `pack:*` 会直接中止。
- **验证**
  - `node scripts/pack-guard.mjs` 在当前未装好依赖的检出上正确列出两项缺失并退出码 1；
  - `tsc` 通过、`pnpm test` 128 项全绿。
  - commit: cef4eb9

### 2026-12-11 · docs: README 只留介绍与操作，细节拆到 docs/，新增 CHANGELOG

- **改了什么**
  - README 从 341 行收缩为「项目介绍 / 快速开始（浏览器与桌面两种方式）/ 五个页面 /
    命令 / 常见问题 / 文档索引」，并补上「常见问题」一节（安装与打包报错的自助排查）。
  - 架构、引擎协议、内容类型口径、分类规则、增量续爬、抓取驱动对比、日志布局不变量、
    跨平台与验证状态，分别拆到 `docs/architecture.md` 与 `docs/design-notes.md`。
  - 新增本文件 `CHANGELOG.md`（含写入约定）。
- **为什么**
  - README 里混了大量「为什么这么设计」的长文，第一次来的人要先翻过几百行才看到怎么跑；
    而每次改动的记录原来完全散在 git log 里，看不出动机与验证方式。
- **影响面**
  - 纯文档调整，无代码改动。README 里指向 `docs/` 的链接已核对。
- **验证**
  - 逐条核对 README 中引用的文件都存在；`docs/` 下四个文档均可在仓库内打开。
  - commit: 见 `git log --grep 'docs: README 只留介绍与操作'`

### 2026-12-11 · fix(pkg): 修掉打包时的 ELOOP，统一 pnpm 版本并改用扁平 node_modules

- **改了什么**
  - `package.json`：`packageManager` → `pnpm@12.26.0`，`engines.pnpm` → `>=12`；
    `electron@^45.7.0`、`electron-builder@^26.18.0` 写进 `devDependencies`。
  - `.npmrc`：`node-linker = hoisted`。
  - `desktop/electron-builder.yml`：`files` 补上 `desktop/main.cjs`。
  - 新增 `desktop/dev.cjs`（`pnpm run desktop` 一直引用它，但文件不存在）。
- **为什么**
  - `ELOOP: too many symbolic links` 的根因是 `@types/node` 变成了**指向自己的 junction**
    （实测 link target 与自身路径完全相同，真实内容被改名到 `.ignored_node`）。
    成因是三套工具写同一棵树：`packageManager` 钉在 pnpm 10、锁文件却已被 pnpm 12 改写
    （`packageManagerDependencies` 是 pnpm 12 的字段）、`node_modules/.package-lock.json`
    说明 npm 也跑过。
  - `files` 漏掉 `desktop/main.cjs` 是独立的打包 bug：`extraMetadata.main` 指向它，
    而 electron-builder 不会自动收集 main 指向的文件，打出来的 app 会找不到入口。
- **影响面**
  - `node-linker` 变更后需要重建 `node_modules`（`pnpm install` 会处理）。
  - 依赖版本未变，只是把已在 `.pnpm` 里的 electron / electron-builder 记进清单。
- **验证**
  - 修好本地那棵树后 `@types/node@22.20.8` 可正常解析，全树无自指链接；
  - `tsc` 通过、构建通过、128 项测试全绿。
  - commit: 7ee5cc4

### 2026-12-11 · fix(ui): 数据浏览去掉横向滚动条并让正文区撑满，输出历史改为左右分栏

- **改了什么**
  - 数据浏览表格改 `table-layout: fixed` + `<colgroup>`：表格宽度恒等于容器，不再有横向滚动条；
    标题列为弹性列（吃掉剩余宽度并换行），其余列定宽；「发表时间」132px 完整显示。
  - 右侧正文区解掉 `max-height: 46vh`，改为 `flex: 1` 撑满卡片剩余高度，底边与左侧表格底边齐平；
    评论区包一层 `.detail-comments`，条数多时自己滚。
  - 输出历史：书库与历史从上下堆叠改为左右并排（0.8fr / 1.2fr），两栏撑满高度、各自内部滚动。
  - 分栏断点 1200 → 1500（输出历史 1300）：更窄时退回上下排。
- **为什么**
  - 用户反馈两处：表格标题列太宽且出现横向滚动条；右侧正文区没撑到底，与左侧表格底边不齐。
  - 「发表时间」列原为 118px，文字实测 99px、扣掉内边距只剩 98px，**差 1px** 总被截成 `2025-10-31 22:…`。
  - 窄窗口下 6 列表格再并排正文栏，标题列会只剩几十像素（虽无滚动条但没法读），故提高断点。
- **影响面**
  - 纯前端样式与视图结构，无需重启宿主，刷新页面即可。
  - 被裁掉的标题/主题/时间加了 `title`，悬停可看全文。
- **验证**
  - 用无头 Chrome + CDP 在 1920×879 与 1440×879 下实测：`scrollWidth-clientWidth = 0`、
    正文与表格底边同为 y=850、输出历史两栏 top 66 / height 799 等高；
  - 截图人工核对；`unit-ui-smoke` 全绿。
  - commit: 1272b3a

### 2026-12-11 · feat(tasks): 任务行新增「打开目录」，输出历史去掉重复入口

- **改了什么**
  - 任务行操作区新增「打开目录」，走 `POST /api/tasks/:id/open`，目录由服务端解析。
  - 输出历史删掉「打开 EPUB 所在目录」（与「打开目录」传的是同一个 `record.outputDir`）。
- **为什么**
  - 用户指出输出历史里两个按钮功能重复，同时希望每个任务都能直接打开自己的产物目录。
  - 目录不能在界面拼：书名、分卷、自定义产物目录都会让 `output/<昵称>` 这种猜测失效。
- **影响面**
  - 新增一个只读接口；`findWorkspaceByTarget` 增加 `fallbackSingle` 选项，
    数据浏览/离线重排保留兜底，「打开目录」关掉（避免打开别人的书）。
- **验证**
  - 新增用例：任务行「打开目录」会请求 `POST /api/tasks/task-1/open` 并提示实际目录；
    输出历史只剩一个「打开目录」（用例里刻意放了带 EPUB 的记录，旧代码必然渲染两个按钮）；
    `outputDirFor` 的正向与空态。128 项全绿。
  - commit: 177a269

### 2026-12-11 · feat(icons): 应用图标与快捷方式图标

- **改了什么**：`desktop/build/` 下补齐多尺寸图标（ico / icns / png / favicon），
  并提供 `pnpm run icons` 从一张 1024 源图重新生成全部尺寸。
- **为什么**：Windows 快捷方式、任务栏、安装包都需要图标；图标只维护一份，避免多处各存一张。
- **影响面**：`favicon.png` 构建时拷到 `dist/web/`。
- **验证**：`unit-icons` 校验各尺寸与格式。
- **commit**: e12cf0d

### 2026-12-11 · fix(tasks): 抽屉不再误关，识别结果就地展示

- **改了什么**：点遮罩/ESC 不再关闭配置抽屉；识别成功后在抽屉顶部显示结果条，抽屉保持打开。
- **为什么**：抽屉里有用户正在填的表单，误触关闭会白填；识别完还要核对参数，关掉等于白跑一次往返。
- **影响面**：`×` 与「取消」仍是显式关闭，有未保存修改时先确认。
- **验证**：`unit-ui-smoke` 中「点遮罩不关闭抽屉」「有未保存修改时点取消会先确认」等用例。
- **commit**: 25decad

### 2026-12-11 · fix(tasks): 抽屉表单布局与识别/保存行为

- **改了什么**：抽屉表单改为两列网格，开关区独立成网格；保存后不再清空表单。
- **为什么**：字段多时单列会被挤成两行；保存即消失会让用户以为丢了。
- **影响面**：仅界面。
- **验证**：`unit-ui-smoke` 表单与保存用例。
- **commit**: 1572adf

### 2026-12-11 · refactor(tasks): 任务配置改为右侧抽屉，任务视图组件化

- **改了什么**：任务配置从页面下方挪进右侧抽屉；`tasks` 视图拆成 draft / task-row / task-editor 三个组件。
- **为什么**：页面里常驻一个编辑卡会挤压任务列表；列表行需要按键控复用（进度事件每秒多次，整块重建会闪、会跳滚动位置、会丢点击）。
- **影响面**：`task-row.ts` 采用键控 patch，仅更新变化的文本/类名/进度条。
- **验证**：`unit-ui-smoke` 中「列表键控复用，状态刷新不重建行 DOM」。
- **commit**: 046eb2b

### 2026-12-11 · feat: 封面图、书籍结构、可编辑分类规则、默认排序与增量续爬

- **改了什么**：48:69 封面合成、书籍结构（分类标题写在该类第一篇、两级目录）、
  `rules/classify-rules.json` 可编辑并可单本覆盖、默认排序（评论数 → 赞同）、增量续爬。
- **为什么**：成书质量与二次抓取成本。分类规则的实测效果见 `docs/design-notes.md`。
- **影响面**：EPUB 结构变化（不放目录页与章节清单页）。
- **验证**：`unit-cover-render`、`unit-zip-epub`、`unit-classify-order`、`integration-incremental`。
- **commit**: fe196a8

### 2026-12-11 · feat: 知乎文集工作台（zhihu-studio）初始版本

- **改了什么**：宿主（零运行期依赖）+ 原生 TS 界面 + 可插拔引擎包 + 五阶段成书流水线。
- **为什么**：把 zhihu-spyder 技能包成带 GUI 的本地工具。
- **影响面**：首次提交。
- **验证**：单测 + 集成测试 + 演示引擎端到端出书。
- **commit**: a7ff4c1
