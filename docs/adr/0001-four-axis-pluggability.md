# ADR-0001：四轴可插拔的边界与验收线

- 状态：已接受
- 日期：2026-12-14
- 相关：`docs/architecture.md`、`rules/README.md`、`CHANGELOG.md`

## 背景

需求原文：「抓取 / 分类 / 排序 / 成书四个功能分别迭代而不影响上下游功能」。
例子：抓取先支持知乎回答与专栏文章，之后要支持知乎想法，再之后要抓雪球；
分类、排序、成书也会按需求迭代。

核对源码后的现状（2026-12-14）：

| 轴 | 现状 | 关键证据 |
|---|---|---|
| 抓取 | 文件级可换：`<dataDir>/packs/<id>/pack.json` + 进程，NDJSON 协议，portfile 握手 | `src/host/config.ts:58-59`、`src/host/engine/packs.ts:126-146` |
| 分类 | 数据可换（`rules/classify-rules.json` + 每本 `_classify_rules.json` + `_taxonomy.json`），算法不可换 | `src/host/book/classify.ts:67-87`、`src/host/book/classify.ts:102-133` |
| 排序 | 纯配置：`SortField` 是闭合字面量联合，主题次序靠写死词表 | `src/shared/contracts.ts:102`、`src/host/book/order.ts:63-106` |
| 成书 | 只有源码级 seam：`StageRegistry.replace/insertAfter/setEnabled` 全仓无调用处 | `src/host/pipeline/registry.ts:84-119`、`src/host/jobs/manager.ts:324` |

也就是说：文档里「想换分类策略就 `registry.replace`」（`src/host/pipeline/registry.ts:5`）目前只是注释，
不是可用的扩展点。四轴中只有抓取真正满足「换实现不动别人」。

## 术语

- **轴**：抓取 / 分类 / 排序 / 成书。四条轴串成一条流水线，只有相邻两轴之间有数据流。
- **接缝（seam）**：轴与轴之间的稳定接口。轴内怎么改，不得越过接缝。
- **规范数据模型（canonical data model）**：`ItemRecord` / `ItemRef` / `AuthorProfile`。
  所有来源（知乎、雪球、以后的站点）都必须先被翻译成它，下游只认它。
- **适配器（adapter）**：把某个站点或某种抓取方式翻译成规范数据模型的那一层；在抓取轴里就是引擎包。
- **归一化（normalizer）**：适配器内部把各来源差异（分页、签名、字段名、评论结构）压平的那一段，
  只允许存在于包内，不允许上浮到宿主。

## 决策

1. **验收线是「轴内可换、轴外零改动」**，判定看两个可观察条件：
   - 换掉本轴实现，只改本轴的目录/配置（`packs/**`、`rules/**`、注册表里的一个条目）；
   - 另外三条轴的源码与测试**一行不改**，且全量测试仍绿。
   不把「第三方靠放文件接入」当作所有轴的通用线：抓取已经做到，其余三轴按各自形态实现。

2. **抓取轴：站点 = 包。** 新增知乎想法、新增雪球，都通过新增/扩展引擎包完成；
   宿主代码里**不得出现站点名与站点专属分支**。现状有两处违规，必须清掉：
   `packs/zhihu-spyder` 硬编码（`src/host/pipeline/stages.ts:662-693`）与 `ZHIHU_*` 环境变量（`src/host/engine/supervisor.ts:122-135`）。

3. **抓取轴：协议版本显式协商。** 包的 `protocol` 与宿主不匹配时必须**明确报错**（现状是静默跳过，`src/host/engine/packs.ts:141`），
   否则「换包」失败会表现为「找不到引擎」，排查成本高。语义对齐插件协议的主/次版本约定：次版本向后兼容、主版本不兼容。

4. **抓取轴：能力声明必须被消费。** `capabilities.sources/features` 决定宿主调不调某条命令、界面显不显示某个入口，
   而不是仅回显（现状见 `src/host/engine/supervisor.ts:207-210`）。预检也不能要求「所有包都需要 Python 和 Chrome」
   （现状 `src/host/engine/packs.ts:150-153` 会把纯 Node 的演示包判为不可用）。

5. **分类轴：规则与算法分离。** 规则继续是仓库里的数据文件；**算法经注册表可换**（内置规则式为默认实现），
   分类器接口固定为「`ItemRecord[]` + 规则 → 每篇的主题与分数」。不引入 LLM、不联网。

6. **排序轴与成书轴：本轮冻结。** 不改造字段集与样式体系；只要求它们不被抓取轴的变化波及。
   冻结理由：排序的可变性用「任务级规则列表」已经够用；成书的可变性（模板/样式）当前没有真实需求方，
   先做会变成没人用的抽象。

7. **数据模型是唯一跨轴契约。** 新来源带来新字段/新内容类型时，扩展 `ItemRecord` / `ItemKind` 并保持旧字段可选；
   下游必须容忍缺失字段（已有先例：`kind !== 'article'` 一律按回答处理，见 `src/host/book/order.ts:144-154`）。

## 后果

- 新增站点/内容类型只需新增包与（必要时）扩展规范数据模型，分类/排序/成书不受影响。
- 抓取轴的预检与能力消费必须先修，否则新包接入的第一步就是假失败。
- 分类轴获得「换算法不动上下游」的能力，但需要先有评测手段，否则换算法等于换感觉。
- 冻结排序与成书意味着：这两轴未来的迭代仍需改宿主源码，属于有意识的取舍，不是遗漏。

## 待定

- 分类器的实现形态（宿主内 TS 模块 / 外部进程）与评测集来源，见对应 openspec change。

## 参考（已核对）

- Ports & Adapters（Cockburn）— https://alistair.cockburn.us/hexagonal-architecture/
- Pipes and Filters（EIP）— https://www.enterpriseintegrationpatterns.com/patterns/messaging/PipesAndFilters.html
- Canonical Data Model（EIP）— https://www.enterpriseintegrationpatterns.com/patterns/messaging/CanonicalDataModel.html
- Normalizer（EIP）— https://www.enterpriseintegrationpatterns.com/patterns/messaging/Normalizer.html
- Anti-Corruption Layer（Microsoft）— https://learn.microsoft.com/en-us/azure/architecture/patterns/anti-corruption-layer
- Terraform plugin protocol（主/次版本兼容）— https://developer.hashicorp.com/terraform/plugin/terraform-plugin-protocol
- LLVM pass plugins（向流水线注入步骤）— https://llvm.org/docs/NewPassManager.html
