# 文集工作台（book-studio）

把各平台作者的公开内容（含知乎专栏）抓下来，自动分类、排序，产出 **Markdown + 单文件 HTML + EPUB3** 的本地工具。
带图形界面，抓取 / 分类 / 排序 / 成书一条流水线跑完。

- **本地跑，数据在自己机器上**：产物就是 `.md` / `.html` / `.epub`，没有云端账号
- **纯 Web 界面**：本机起一个服务、浏览器打开即用，不依赖桌面客户端
- **登录一次就够**：按当前引擎登录并记住凭据，之后不用反复登录
- **抓取引擎可整包替换**：站点改版或新增站点（如雪球）时，只需在 `packs/` 里增删包；每个包自带图标与登录文案，界面与成书流程不用动
- **运行期零 npm 依赖**：ZIP / Markdown→XHTML / 分类 / EPUB 都是自己实现的

> 变更历史见 [CHANGELOG.md](CHANGELOG.md)；架构边界见 [docs/architecture.md](docs/architecture.md)。

---

## 1. 快速开始

环境：**Node 20+**（自带 Corepack）、**pnpm 12**。

```bash
cd zhihu-studio
corepack enable         # 一次性：启用 pnpm
pnpm install            # 只装开发依赖（运行期零依赖）
pnpm run build          # 编译 TS + 拷贝前端资源
pnpm start              # 启动本地服务并自动打开浏览器
```

打开后：

1. 进「设置」→ 用当前引擎的按钮登录一次即可一直用
2. 回「任务管理」→ 新建任务 → 粘贴作者主页链接 → 识别链接 → 开始

> 服务默认只监听 `127.0.0.1`，即「只给本机用」；部署到自有域名时的鉴权与反向代理尚未实现。

### 数据与产物目录

设置页「作品目录」带「检查」（验证可写）与「打开」按钮，改动立即生效；保存时会校验可写，不可写会明确报错且不改动现有配置。默认 `<数据目录>/output`。

应用数据目录沿用旧位置 `%LOCALAPPDATA%\zhihu-studio`（macOS：`~/Library/Application Support/zhihu-studio`），这样改名后原有任务、作品与主题设置不会丢；改动**需重启**，保存时会把 `settings.json` 与 `tasks.json` 预写到新目录，重启后配置照旧。也可用启动参数直接指定（优先级最高）：

```bash
pnpm start -- --data-dir D:\zhihu-data
```

每本书在作品目录下是一个独立文件夹（原创文集在 `<作者昵称>/`，赞同合集单独在 `<作者昵称>的赞同/`，互不覆盖），含 `00_目录.md`、按主题分的 Markdown、`单文件版/<书名>.html`、`<书名>.epub`、`_assets/`、`_store/`。

---

## 2. 五个页面

| 页面 | 作用 |
|---|---|
| 任务管理 | 填链接、识别作者、配参数、开始/取消/离线重排/打开产物目录 |
| 运行日志 | 阶段进度条 + 结构化日志（级别/来源/关键字过滤、跟随最新） |
| 数据浏览 | 概览统计、内容列表（搜索/筛选/排序/分页）、正文预览、分类表编辑 |
| 输出历史 | 书库与历次产物并排展示，直接打开目录 |
| 设置 | 登录与自检、作品目录、图片档位、界面主题、抓取引擎 |

---

## 3. 命令

```bash
pnpm run build       # 编译 TS + 拷贝前端资源
pnpm start           # 启动本地服务（--port / --data-dir / --no-open）
pnpm run dev         # 启动但不自动开浏览器
pnpm test            # 全部单测 + 集成测试
pnpm run verify      # clean + build + check:pacing + check:docs + test:only
pnpm run clean       # 清理构建产物
pnpm run favicon     # 重新生成页签图标（需 Python + Pillow）
```

常用参数：`node dist/host/main.js --port 8791 --data-dir D:\zhihu-data --no-open`

---

## 4. 常见问题

**`pnpm install` 报 `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION`**
pnpm 12 默认拒绝安装「发布不满 24 小时」的包，而锁文件里的 `@types/node` 恰好属于这种。`.npmrc` 已针对这一个包做豁免；**如果仍报错**，按提示的包名在 `.npmrc` 追加一行 `minimum-release-age-exclude[] = <包名>`。

**`ELOOP: too many symbolic links encountered`**
`node_modules` 被不同版本的 pnpm（或 npm）交替写过，junction 变成了自指环。删掉 `node_modules` 用同一个 pnpm 重装；本项目已用 `node-linker=hoisted` 规避这类问题。

**别混用 pnpm 版本，也别混用 npm。** `package.json` 的 `packageManager` 与 `pnpm-lock.yaml` 的 `packageManagerDependencies` 是同一份约定，锁文件被哪个 pnpm 写过就继续用那个大版本。

---

## 5. 文档索引

| 文档 | 内容 |
|---|---|
| [CHANGELOG.md](CHANGELOG.md) | 每次改动：改了什么 / 为什么 / 怎么验证 |
| [docs/architecture.md](docs/architecture.md) | 架构取舍与不可变的语义边界 |
| [docs/design-notes.md](docs/design-notes.md) | 部署边界 |
| [rules/README.md](rules/README.md) | 分类词表的编辑判断 |
| [packs/zhihu-spyder/PACK.md](packs/zhihu-spyder/PACK.md) | 知乎引擎包依赖与外部事实 |
| [packs/xueqiu-spyder/PACK.md](packs/xueqiu-spyder/PACK.md) | 雪球引擎包与本地 skill 的映射 |
| [docs/agents/handoff.md](docs/agents/handoff.md) | 交接：代码里查不到的事实 |

---

仅供个人学习与技术研究使用；请遵守各来源站点的用户协议与相关法律法规，不要用于未授权的传播或商业用途。
