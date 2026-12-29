# 引擎包：zhihu-spyder

结构、环境变量、NDJSON 协议、命令、封面与图片压缩参数以 `pack.json`、`engine.py`、`adapter.py`、`cover.py`、`imageopt.py` 和 `requirements.txt` 为准。依赖 `playwright` / `markdown` / `Pillow`，`selftest` 会检查三者。

界面展示：`pack.json` 的 `icon`（`icon.svg`）是设置页里本引擎的图标，`loginLabel`（「登录知乎」）是当前引擎的登录按钮文案；新增其它站点引擎时照此声明即可，宿主按包读取，不写死站点名。

## 代码与测试查不到的外部事实

- **赞同列表**：个人主页 `/likes` 实测 404（不要照猜 `/members/<token>/likes`）；真实入口是 `/api/v3/moments/<url_token>/activities`，跟随 `paging.next`、`paging.is_end`。活动流每页约 7 条，混有 `MEMBER_CREATE_PIN` / `MEMBER_VOTE_PIN` / `MEMBER_FOLLOW_*` / `feed` 等动作；本人赞同会标「仅自己可见」，看别人只能取到对方公开的赞同。
- **19 位 id**：知乎回答/问题 id 实测 19 位，超 JS 安全整数上限；浏览器接口响应在 Python 侧解析 JSON（`session.py`），否则页面内 `JSON.parse` 会把 id 舍入成错误值，随后取正文 404。
- **文章专栏**：只在详情 SSR `article.column` 出现，列表 JSON 无；个别文章实测 `hasColumn=false`、`contributions=[]`（第四章没挂进自身专栏），`articlesCount` 可能滞后。专栏不是唯一证据，宿主还有标题篇章序号规则与唯一缺号补全。
- **图片 URL 重复**：知乎常把同一张图挂多个 URL，过去会因 URL 不同而重复进包；按字节去重有效。
- **深分页**：知乎对列表接口有约 1000 条的隐式上限，触到上限后转 HTML 分页续抓；真实风控边界需要真实登录态验证，本机回归用假服务器覆盖。
- **已注销账号**（2026-12-28 实测 `people/975e91d7c7a5cdccba09d4176fa71ff7`）：`/api/v4/members/<token>`、`/answers`、`/questions` 全部 HTTP 410 + `error.code=310000`（`UserRegulateError` / `AccountDestroyError`「该账号已注销」）；`/people/<token>` 是 zse-ck 403。这是终态，不重试也不回落浏览器。`/api/v3/moments/<token>/activities` 仍 200，但返回的是他人的 feed 流（本人赞同过/推荐的内容），不是其本人创作，不能用来恢复销号作者文集。
- **专栏**（2026-12-28 实测）：专栏元信息在 `https://zhuanlan.zhihu.com/api/columns/<id>`（title/description/items_count/articles_count/followers）。**专栏里装的多是回答而不是文章**：`c_1241439636796358656`（「人生翻盘指南」）`items_count=20`、`articles_count=0`，`/api/v4/columns/<id>/articles` 永远 `totals=0`；完整清单只在 `/api/v4/columns/<id>/items?offset=&limit=`（回答/文章/想法混合，按每条 `type` 归一化，游标 `paging.next`/`is_end`/`totals`，无 include）。总数取 `items_count`（`articles_count` 可能为 0）。链接形态有 `www.zhihu.com/column/<id>`、`zhuanlan.zhihu.com/column/<id>`、`zhuanlan.zhihu.com/<slug>`（`/p/<id>` 是文章，不是专栏）。专栏页 SSR 的 `js-initialData` 里 `answers`/`articles` 都是空的，HTTP 模式抓不到清单时要回落浏览器。
- **风控与空正文**（2026-12-22 实测）：账号被风控时 HTTP 内容页反复 403，浏览器打开内容页 200 却没有正文；
  每篇在「接口 → SSR → DOM」之间重试约 7.5s，曾连写 471 个空正文占位、耗掉一小时并加重限制。
  现在：HTTP 内容页 403 后本轮停用 HTTP，不再逐篇白发 403；浏览器连续 3 篇抓不到正文即抛
  `RiskControlError` 提前停本轮。宿主侧同时把占位正文标注为失败（不写进书稿、下次增量自动补抓），
  并在连续空正文时急停、给出明确提示；恢复抓取前先确认登录态，别连续重试。
- **抓取频率**：统一走包根 `pacer.py`（与雪球包逐字节一致），按「累积疲劳 + 风控冷却」限速：
  连续成功只收紧到随累计请求数抬高的下限（默认 2s 起步，约 1.4s→2.1s→2.8s），
  403/401/429/5xx、200 空正文、验证页均立即 ×2.5 退让并进入至少 20 次请求的冷却期；
  全局协调器让 HTTP 与浏览器两条路径、多个任务共用一份节奏。详见 `docs/pacing-policy.md`。
