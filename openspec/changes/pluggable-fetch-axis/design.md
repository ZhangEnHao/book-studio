# Design

## Context

See `proposal.md — Why`. Constraints that shape the approach:

- 宿主零运行期依赖（`docs/design-notes.md:111`），所以协商、重启、参数透传都必须是纯 Node 标准库实现。
- 握手是 portfile + loopback TCP（`src/host/engine/supervisor.ts:1-8`），不能用子进程管道传数据，参数也只能走环境变量。
- 现有包清单只有 `protocol: 1` 一个数字（`packs/*/pack.json`），两份包已在用，不能一次打断。
- 现有预检把 Python 与 Chrome 视为所有包的共同前提（`src/host/engine/packs.ts:148-171`），这是可用性误判的直接原因。
- 离线重排版路径绕过协议直接调用 `packs/zhihu-spyder/cover.py`（`src/host/pipeline/stages.ts:662-693`），是宿主里最硬的站点耦合。

## Goals / Non-Goals

**Goals:**

- 预检、可用性、能力门控、参数、重启，全部由清单声明驱动。
- 宿主源码中不再出现站点名与站点专属分支（包 id、路径、环境变量前缀都算）。
- 旧清单（数字协议、无 `kinds`、无参数）继续可读，不改用户已有的 `settings.json`。

**Non-Goals:**

- 不给包做沙箱与权限隔离（Cookie 传递边界单独立项）。
- 不做从磁盘加载任意阶段代码（ADR-0001 决策 6 的边界）。
- 不改分类/排序/成书的算法与样式。

## Decisions

### D1 协议版本：`{major, minor}`，主版本必须相等

清单里 `protocol` 接受两种写法：数字 `1`（等价 `1.0`）与对象 `{major, minor}`。判定规则：`major` 相等即可用；`minor` 只增不改语义。不符合项不丢弃，进入 `PackInfo.unusableReasons`。

替代方案：semver 字符串（`"1.2.0"`）——被否，因为需要解析与填充位约定，且与「次版本只做加法」的表达力重复。

### D2 预检按清单求值，而不是按「所有包」

- Python：`runtime.command` 里出现 `{python}` 才探测。
- Chrome：清单 `capabilities.features` 含 `browser_login`，或用户把 `fetchDriver` 设为 `browser` 时才探测。
- 结果 `PackInfo.probe.missing` 只列该包真正缺的东西；`available` = 缺失列表为空。

替代方案：清单里加显式 `requires: {python, chrome}` 声明——更直接，但要改两份现有清单且发明冗余信息；命令占位符本身就是权威声明，先不引入。

### D3 能力门控放在宿主一处，用 `supports(feature)`

`EngineSupervisor` 已经记下 `hello` 返回的能力（`supervisor.ts:207-210`）；补一个 `supports(feature: EngineFeature): boolean`，由流水线阶段与界面共用。

- 评论阶段：`supports('comments')` 为假则整段跳过并记「该包不支持评论」，任务不失败。
- 图片下载：`supports('images')` 为假则不请求 `asset.fetch`，条目保留原始 URL。
- 封面：`supports('cover')` 为假则走文字封面页。
- 设置页：登录与自检按钮按声明显示/隐藏。

替代方案：让包对不支持的命令返回 `UNKNOWN_COMMAND` 再分支——被否，把「声明」降级成「试错」，日志会长满噪音。

### D4 参数走环境变量 `PACK_PARAM_<KEY>`

设置里新增 `packParams: Record<string, string | number | boolean>`（按包 id 分组），保存时按该包 `params` 的 `type`/`min`/`max`/`options` 校验；启动时展开为 `PACK_PARAM_REQUESTDELAY=2` 这类变量（key 大写、非字母数字转下划线）。

替代方案：走 `hello` 的参数或运行时命令——被否，端口握手之后引擎已在跑，改参数要重启进程，反而复杂。

### D5 重启策略：有界 + 退避，仅针对非主动退出

非主动退出后最多重启 3 次，间隔 500ms → 1s → 2s。重启次数与结果写入任务日志；耗尽后把「连续退出」的最终原因抛给调用方。进行中的请求已经随连接断开失败，错误码保持 `ENGINE_IO`。

替代方案：无限重启——被否，会让一个坏包把任务挂死而不是给出可读失败。

### D6 去站点化：`PACK_*` 环境变量 + 封面走能力

- 环境变量改为 `PACK_PORTFILE` / `PACK_TOKEN` / `PACK_DATA_DIR` / `PACK_RUNTIME_DIR` / `PACK_PROFILE_DIR` / `PACK_DEBUG_PORT` / `PACK_CHROME_PATH` / `PACK_REQUEST_DELAY` / `PACK_COOKIE` / `PACK_SIGNER_CMD` / `PACK_DRIVER`；旧 `ZHIHU_*` 同值再发一份，保留一个兼容期（包内读取顺序：新名优先）。
- 离线封面：删掉硬编码的 `packs/zhihu-spyder/cover.py` 分支；改为若该书的包声明了 `cover` 且进程可用，则走 `cover.render`；否则退回文字封面页。离线场景拿不到引擎时，退回文字封面并记一条 info 级日志。

替代方案：给清单加 `offlineCover: {command}` 声明——被否，等于把协议再开一个洞；先用既有能力，真的需要再议。

### D7 内容类型声明化，宿主保留基础集合

清单新增 `capabilities.kinds: ItemKind[]`。宿主维护「基础集合」（answer / article / pin / note）+ 各包声明集合的并集；落库时：

- 声明内且宿主认识 → 走专属渲染；
- 声明内但宿主不认识 → 走通用渲染（标题 + 正文 + 元信息），书名与统计按「其他内容」计；
- 不在声明内 → 记契约违规（日志 + 该条目被跳过），不中断任务。

`ItemKind` 联合保留基础值，但新增一个开放读取路径（`string` 收窄到已知集合，未知按 `unknown` 处理）。

替代方案：把 `ItemKind` 完全改成 `string`——被否，会失去类型检查与穷尽性，改动面也更大。

## Risks / Trade-offs

- [旧包不声明 `kinds`，会被判契约违规] → 未声明 `kinds` 视为「继承基础集合」，只在日志提示建议补充。
- [环境变量双写会污染子进程环境] → 兼容期结束即删旧名，CHANGELOG 记一条移除计划。
- [重启可能让引擎重复执行半截命令] → 只对「进程已退出」的情形重启；命令本身不重放，重放由阶段的重试语义决定。
- [能力门控让用户「以为坏了」] → 被门控跳过的阶段在界面显示「该包不支持」而不是空白。
- [参数校验放前端与后端两处，易漂移] → 校验函数放 `shared/`，界面与保存接口共用一份。

## Migration Plan

1. 先落 `protocol` 双写法与预检改造（两份现有清单立即变可用，测试同步调整）。
2. 再落能力门控与参数（界面新增区块，旧设置文件无需迁移）。
3. 最后落重启与去站点化（环境变量双写、封面改走能力）。
4. 回滚：逐项独立提交，任一步可单独 revert；`protocol` 双写法保证回滚后旧清单仍可读。

## Open Questions

（无。分类轴的评测集与实现形态在后续变更中决定，不影响本变更的任务拆分。）
