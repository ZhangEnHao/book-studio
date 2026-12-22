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
