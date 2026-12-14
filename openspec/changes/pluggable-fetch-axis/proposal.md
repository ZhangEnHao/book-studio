# Proposal

## Why

抓取轴现在已经能「换整包」，但换包的失败方式是错的：预检把所有包都当成需要 Python + Chrome，纯 Node 的演示包一上来就被判「不可用」；`pack.json` 里声明的参数没有任何消费方；`capabilities.features` 只被回显，不用来决定调不调某条命令；引擎崩溃后正在跑的请求直接失败；`protocol` 不匹配的包被静默跳过、连日志都没有。同时宿主里残留站点专属分支（`stages.ts` 里硬编码 `packs/zhihu-spyder/cover.py`、`ZHIHU_*` 环境变量），使「加知乎想法」「加雪球」必然要改到宿主。

ADR-0001 把验收线定成「轴内可换实现，另三轴源码与测试零改动」；这份变更实现该验收线在**抓取轴**上的部分，让新增来源与新增内容类型只靠新增包 + 规范数据模型完成。

## What Changes

- **包预检按声明求值**：只有 `runtime.command` 用到 `{python}` 的包才要求 Python；只有声明 `browser_login`（或 `fetchDriver=browser`）的包才要求 Chrome。**BREAKING**（对依赖「缺 Chrome 即不可用」判定的界面与测试）。
- **协议版本显式协商**：`pack.json` 的 `protocol` 从数字改为 `{ "major": 1, "minor": 0 }` 形式（同时接受旧数字 `1` 视作 `1.0`）；发现阶段不兼容时记录原因并通过 `ServerInfo` 暴露，`pickPack` 报明确错误而不是「没有找到引擎包」。**BREAKING**（包清单格式）。
- **能力声明被消费**：新增宿主侧 `supports(feature)` 判定，评论、图片、增量、封面、登录、自检等入口与调用按声明开关；未声明的能力不再发起调用。
- **包参数 schema 生效**：设置页按当前包的 `params` 渲染引擎参数，值写入设置并作为 `PACK_PARAM_<KEY>` 传给引擎进程。
- **进程崩溃自动重启**：非主动退出后在退避策略内重启有限次，重启耗尽才让请求失败，并把「重启过」写进日志与引擎状态。
- **宿主去站点化**：`ZHIHU_*` 运行期变量改为中性的 `PACK_*`（保留旧名一份兼容期），移除 `stages.ts` 里对 `zhihu-spyder/cover.py` 的硬编码，离线封面改走已声明的 `cover` 能力或退回文字封面。
- **内容类型声明化**：包在 `capabilities.kinds` 里声明自己产出的内容类型；宿主按声明校验并容忍未知类型走通用渲染，不再要求先改 `ItemKind` 联合。

## Capabilities

### New Capabilities

- `engine-pack`: 宿主与引擎包之间的契约——发现、协议版本协商、能力与参数声明、预检、进程生命周期与崩溃恢复、命令调用的能力门控。
- `content-model`: 跨轴规范数据模型——`ItemRecord` / `ItemRef` / `AuthorProfile` 的字段契约、内容类型声明与校验、缺失字段的下游容忍规则、归一化职责归属。

### Modified Capabilities

（无：本项目此前没有 `openspec/specs/` 条目，本次为首批能力规格。）

## Impact

- 代码：`src/host/engine/packs.ts`、`src/host/engine/supervisor.ts`、`src/host/engine/client.ts`、`src/host/pipeline/stages.ts`、`src/host/jobs/manager.ts`、`src/shared/contracts.ts`、`src/host/server/api.ts`、`src/web/views/settings.ts`。
- 包清单：`packs/zhihu-spyder/pack.json`、`packs/demo-offline/pack.json`（`protocol` 形式与 `kinds` 声明）。
- 兼容性：旧格式 `protocol: 1` 仍可读；`ZHIHU_*` 环境变量保留一个兼容期；已有设置文件不需要迁移（新参数默认为空）。
- 测试：新增预检/协商/能力门控/重启/参数透传的用例；现有集成测试需按新预检语义调整（演示包应判为「可用」）。
- 不在本次范围内：分类算法与评测（另开变更）、排序与成书的可插拔（ADR-0001 已冻结）。
