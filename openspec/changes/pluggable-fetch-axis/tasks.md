# Tasks

## 1. 协议版本与清单格式

- [ ] 1.1 在 `src/shared/contracts.ts` 把 `PackManifest.protocol` 改为接受 `number | { major: number; minor: number }`，新增 `PackInfo.unusableReasons: string[]`，并导出 `normalizeProtocol()`（数字 `N` → `{major: N, minor: 0}`）；验证：`unit-pack-protocol` 覆盖数字、对象、缺字段三种输入。
- [ ] 1.2 `src/host/engine/packs.ts` 的 `loadPacks` 改为按主版本判定，不兼容项返回带原因的条目而非 `continue`；验证：单测断言 `protocol: 2` 的包出现在结果里且 `unusableReasons` 含两个版本号。
- [ ] 1.3 `src/host/jobs/manager.ts` 挑选包时对「全部不可用」给出含扫描目录与各自原因的报错；验证：集成测试断言错误消息含两份目录路径与原因。
- [ ] 1.4 更新 `packs/zhihu-spyder/pack.json` 与 `packs/demo-offline/pack.json` 为新写法并跑 `pnpm run build && pnpm test`；验证：两包均可发现、`demo-offline` 可被选中。

## 2. 预检按清单求值

- [ ] 2.1 `probePack` 改为按 `runtime.command` 是否含 `{python}` 决定是否探测 Python；验证：单测中只含 `{node}` 的包在 Python 缺失时 `available === true`。
- [ ] 2.2 Chrome 需求改由 `capabilities.features` 含 `browser_login`（或全局 `fetchDriver === 'browser'`）决定；验证：单测断言无浏览器时、未声明登录能力的包 `missing` 为空，声明的包 `missing` 含浏览器条目。
- [ ] 2.3 `EngineSupervisor.start` 只在命令含 `{python}` 时要求 Python，否则跳过探测并直接用 `{node}`；验证：`unit-logbus-engine` 新增用例：Node 包在无 Python 环境启动成功。
- [ ] 2.4 设置页可用性展示改用新的 `missing` 语义；验证：`unit-ui-smoke` 断言不可用原因按包渲染。

## 3. 能力门控

- [ ] 3.1 `EngineSupervisor` 增加 `supports(feature)`，基于 `hello` 回传能力并回落到清单声明；验证：单测覆盖「回传优先于清单」与「清单缺失即 false」。
- [ ] 3.2 评论阶段在 `supports('comments')` 为假时跳过并记录「该包不支持评论」，任务不失败；验证：集成测试断言该任务成功且 `commentsKept` 为 0。
- [ ] 3.3 图片下载与封面按 `images` / `cover` 声明门控，未声明则保留原始 URL、退回文字封面；验证：单测断言未声明 `cover` 时产物为文字封面页。
- [ ] 3.4 设置页的登录与自检入口按 `browser_login` / `selftest` 显示；验证：`unit-ui-smoke` 断言两个入口的显示条件。

## 4. 参数 schema 生效

- [ ] 4.1 `AppSettings` 新增 `packParams: Record<string, Record<string, string | number | boolean>>`，默认空对象，旧设置文件无需迁移；验证：读取旧 `settings.json` 后该字段为空且不报错。
- [ ] 4.2 在 `shared/` 增加参数校验函数（type/min/max/options），保存接口与界面共用；验证：单测覆盖超界、类型不符、非法选项三种拒绝。
- [ ] 4.3 设置页按当前包 `params` 渲染控件并保存到 `packParams[packId]`；验证：`unit-ui-smoke` 断言 label/default 来自清单、超界保存被拒绝。
- [ ] 4.4 启动引擎时把参数展开为 `PACK_PARAM_<KEY>` 传入环境；验证：引擎侧测试或日志断言收到预期的参数变量。

## 5. 崩溃恢复

- [ ] 5.1 `EngineSupervisor` 对非主动退出执行最多 3 次退避重启（500ms/1s/2s），记录每次尝试；验证：单测用假进程模拟一次崩溃，断言任务继续且日志含重启。
- [ ] 5.2 重启耗尽时抛出含尝试次数的错误；验证：单测断言错误消息含次数与最后一次退出码。
- [ ] 5.3 主动 `stop()` 不触发重启；验证：单测断言 `stop()` 后 `state === 'stopped'` 且无重启日志。

## 6. 去站点化

- [ ] 6.1 环境变量改为 `PACK_*` 并同值双写旧 `ZHIHU_*` 一个兼容期；验证：单测断言两套变量都存在且同值，并在 CHANGELOG 记移除计划。
- [ ] 6.2 删除 `stages.ts` 里对 `packs/zhihu-spyder/cover.py` 的硬编码，离线封面改走 `cover.render` 能力或文字封面；验证：集成测试用 `demo-offline` 离线重排一本书，断言产出文字封面且日志无站点名。
- [ ] 6.3 全仓搜索 `zhihu-spyder`、`ZHIHU_` 在 `src/` 下的引用并逐处消除或移入包内；验证：`grep` 结果为空（除兼容期双写点与其注释）。

## 7. 内容类型声明化

- [ ] 7.1 清单新增 `capabilities.kinds`，未声明时视为继承基础集合；验证：单测断言缺省继承、显式声明覆盖。
- [ ] 7.2 落库时按声明校验，未知但已声明的 kind 走通用渲染，未声明的记契约违规并跳过该条目；验证：单测覆盖三种分支，断言任务不被中断。
- [ ] 7.3 书名规则与统计对未知 kind 使用「其他内容」口径；验证：单测断言只有未知 kind 的书名后缀与计数。
- [ ] 7.4 在两份现有清单里补 `kinds` 并在 `docs/architecture.md` 记录声明格式；验证：文档中的示例与清单一致，`pnpm run verify` 全绿。

## 8. 集成验证

- [ ] 8.1 用 `demo-offline` 跑一次完整流水线（含离线重排），断言产物、封面回退与日志无站点名；验证：`pnpm test` 中 `integration-pipeline` 与新增用例通过。
- [ ] 8.2 更新 `docs/architecture.md` 与 `CHANGELOG.md`，说明协议版本、能力门控、参数与重启语义；验证：文档描述与当前行为一致，`pnpm run verify` 全绿。

## Workflow follow-up

- 变更实施完成后归档该 change（`openspec archive`），把增量规格并入 `openspec/specs/`。
- 分类轴（向量化 + 评测）另开 change，不在本次范围。
