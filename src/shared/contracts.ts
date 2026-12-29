/**
 * 前后端共享契约（单一事实来源）。
 *
 * 这一层是「可插拔」的关键：GUI、抓取引擎包、成书流水线三方只依赖本文件的类型，
 * 任何一方替换掉（比如知乎改版后换掉整份爬取脚本）都不需要改另外两方。
 */

// ---------------------------------------------------------------- 内容条目
/**
 * 内容来源：作者自己发布（回答/文章），或作者赞同过的内容。
 *
 * 赞同内容里的单篇仍然是 answer / article，来源只决定「从哪里列清单」；
 * 下游分类、排序、成书只认条目自身的 kind。
 */
export type ContentSource = 'authored' | 'liked' | 'column';

/** 内容类型。引擎包必须声明自己支持哪些（见 EngineSourceId）。 */
export type ItemKind =
  | 'answer'
  | 'article'
  | 'pin'
  | 'question'
  | 'column'
  | 'collection'
  | 'topic';

/** 正文图片：url 是原始地址，file 是落到 `_assets/` 下的文件名。 */
export interface ImageRef {
  url: string;
  file: string;
  bytes?: number;
  /** 引擎包自己记录的下载路由，排错用。 */
  route?: string;
}

/** 知乎专栏归属：文章详情里的 column 摘要（不是把回答归类的主题）。 */
export interface ItemColumn {
  id: string;
  /** 保留知乎原名（可能带书名号），分类时再归一成系列名。 */
  title: string;
  url?: string;
  /** 知乎侧声明的文章数；可能滞后于实际抓到的篇数，只作展示/线索，不拿来截断。 */
  articlesCount?: number;
}

/** 一条评论（楼中楼通过 replies 递归展开）。 */
export interface CommentNode {
  id: string;
  author: string;
  authorToken?: string;
  authorBadge?: string;
  voteup: number;
  time: string;
  text: string;
  isAuthor: boolean;
  isPinned: boolean;
  isCollapsed?: boolean;
  replies: CommentNode[];
  replyTotal?: number;
}

/** 一篇归档内容（工作区存储的最小单元）。 */
export interface ItemRecord {
  id: string;
  kind: ItemKind;
  /** 条目来自哪个任务来源；旧缓存没有该字段，按 authored 处理。 */
  source?: ContentSource;
  title: string;
  question?: string;
  url: string;
  author: string;
  authorToken?: string;
  /** 毫秒时间戳；0 表示未知。 */
  createdAt: number;
  updatedAt?: number;
  voteup: number;
  commentCount: number;
  /** 正文 Markdown（图片链接仍是原始 URL，排版时才换成本地路径）。 */
  bodyMd: string;
  images: ImageRef[];
  topic?: string;
  series?: string;
  seriesNo?: number | null;
  /** 文章所属的知乎专栏；旧缓存/回答没有这个字段。 */
  column?: ItemColumn;
  comments?: CommentNode[];
  commentsKept?: number;
  commentNote?: string;
  /** 正文指纹，除重用。 */
  fingerprint?: string;
  fetchedAt: number;
  /** 正文取自哪条降级路径：api / ssr / dom / cache。 */
  detailRoute?: string;
  /** 赞同/评论统计已核实（旧 HTTP-SSR 缓存缺统计，联网时补抓一次后置位）。 */
  statsVerified?: boolean;
  warnings?: string[];
  /** 正文抓取状态：failed 表示正文没抓到（风控/限流/空响应），下次运行会自动补抓。 */
  status?: 'failed';
}

/** 列表阶段产出的轻量条目（不含正文）。 */
export interface ItemRef {
  id: string;
  kind: ItemKind;
  url: string;
  title?: string;
  createdAt?: number;
  voteup?: number;
  commentCount?: number;
  question?: string;
  /** 列表已带出的原作者（赞同内容必填；抓正文前用于保底署名）。 */
  author?: string;
  authorToken?: string;
  /** 列表若带出专栏归属则沿用；详情阶段会用更完整的字段覆盖。 */
  column?: ItemColumn;
}

export interface AuthorProfile {
  token: string;
  screenName: string;
  headline?: string;
  description?: string;
  avatarUrl?: string;
  profileUrl: string;
  answersCount: number;
  articlesCount: number;
  pinsCount?: number;
  followersCount?: number;
  source?: string;
}

// ---------------------------------------------------------------- 任务配置
export type SortField = 'createdAt' | 'updatedAt' | 'voteup' | 'commentCount' | 'title';
export type SortDirection = 'asc' | 'desc';

export interface SortRule {
  field: SortField;
  direction: SortDirection;
}

/**
 * 默认排序：评论数多的在前，其次点赞多的在前。
 *
 * 放在 shared 里，宿主（抓完排序）与界面（新建任务的默认值）共用同一份定义，
 * 免得两边各写一份、迟早对不上。
 */
export const DEFAULT_SORT: SortRule[] = [
  { field: 'commentCount', direction: 'desc' },
  { field: 'voteup', direction: 'desc' },
];

export type ImageMode = 'hd' | 'original' | 'none';

/** 抓取方式：auto = 有 Cookie 先走 HTTP（免 Chrome），失败回落浏览器。 */
export type FetchDriver = 'auto' | 'http' | 'browser';

/** 一条抓取任务（GUI 的任务管理页编辑，落盘到 tasks.json）。 */
export interface TaskConfig {
  id: string;
  /** 知乎链接 / url_token / 昵称。 */
  target: string;
  /** 这个任务使用的引擎包 id；旧任务没有该字段，按设置里的默认引擎处理。 */
  packId?: string;
  /** 新建任务选中的内容类型（引擎不同，同名 kinds 的展示也可能不同）。 */
  contentType?: string;
  /**
   * 创建时间（毫秒）。界面按它「新任务在前」排；
   * 早期版本的任务没有这个字段，读取时按 0 处理（排在新建任务之后，彼此保持原顺序）。
   */
  createdAt?: number;
  /**
   * 最近一次开始运行的时间（毫秒）。重新运行的任务也要排到最前，
   * 与 createdAt 分开记：重新运行不是新建任务，不该篡改创建时间。
   */
  lastRunAt?: number;
  /** 抓取方式覆盖（留空沿用全局设置）。 */
  fetchDriver?: FetchDriver;
  /** 书名，留空则用「（昵称）的知乎（回答合集 / 文章合集 / 文集）」（见 shared/naming.ts）。 */
  name?: string;
  authorName?: string;
  /** 要抓的单篇类型；回答与文章。 */
  kinds: Array<'answer' | 'article'>;
  /** 内容来源：默认作者本人发布；liked = 该用户赞同过的回答/文章。 */
  source?: ContentSource;
  sort: SortRule[];
  /** true：不分主题，整本按排序规则平铺。 */
  flat: boolean;
  /** 只抓赞同最高的前 N 篇（文章不占名额）。 */
  top?: number | null;
  maxPages?: number | null;
  days?: number | null;
  since?: string | null;
  until?: string | null;
  limit?: number | null;
  withComments: boolean;
  commentScan: number;
  commentTop: number;
  commentReplies: number;
  /** 图片档位；默认 original（原图）。 */
  imageMode: ImageMode;
  /** 使用外部分类表（taxonomy.json / 指定路径）。 */
  useTaxonomy: boolean;
  taxonomyPath?: string | null;
  /** 增量续爬：第二次只抓新增。 */
  incremental: boolean;
  /** 忽略断点，从第一页全量抓。 */
  full: boolean;
  /** 忽略缓存，重抓正文与评论。 */
  force: boolean;
  /** 只重新排版，不联网（用工作区已有数据重建产物）。 */
  offline: boolean;
  /** 一本书最多容纳多少篇，超过则自动分卷；0 = 不分卷。 */
  volumeLimit: number;
  /** 每本 EPUB 最多多少 MB，超过则按实际体积自动分卷；0 = 不限（微信读书导入建议填 50）。 */
  volumeBytes?: number;
}

export type TaskStatus =
  | 'idle'
  | 'running'
  | 'success'
  | 'partial'
  | 'failure'
  | 'cancelled'
  /** 上次运行被关闭或异常退出截断：缓存还在，下次按增量继续。 */
  | 'interrupted';

/** 本轮运行方式：只用于把「首次运行 / 增量更新 / 全量重抓」说清楚。 */
export type RunMode = 'initial' | 'incremental' | 'refresh' | 'full' | 'offline';

export interface TaskRuntime {
  taskId: string;
  status: TaskStatus;
  runId?: string;
  /** 本轮运行方式；旧记录没有该字段，界面按普通运行展示。 */
  mode?: RunMode;
  startedAt?: number;
  finishedAt?: number;
  message?: string;
  progress?: RunProgress;
  /**
   * 本轮各阶段的最后一条进度（含 `elapsedMs`）。
   *
   * 只留 `progress`（当前阶段）时，跑完就只剩下最后一个阶段，
   * 界面上便只能看到「收尾 0s」——之前每个节点用了多久全丢了。
   */
  stages?: RunProgress[];
  result?: BuildResultSummary;
}

// ---------------------------------------------------------------- 运行进度
export type StageStatus =
  | 'waiting'
  | 'start'
  | 'progress'
  | 'success'
  | 'partial'
  | 'failure'
  | 'skip';

export interface RunProgress {
  runId: string;
  taskId: string;
  stage: StageId;
  stageTitle: string;
  status: StageStatus;
  done: number;
  total: number;
  message: string;
  updatedAt: number;
  /** 本阶段开始时间（`start` 时写入，用于跑动中显示实时耗时）。 */
  startedAt?: number;
  /** 本阶段实际耗时（毫秒）：只在该阶段结束时才有值。 */
  elapsedMs?: number;
}

/** 流水线阶段标识；顺序即执行顺序。 */
export type StageId =
  | 'config'
  | 'resolve'
  | 'list'
  | 'detail'
  | 'comments'
  | 'dedupe'
  | 'classify'
  | 'order'
  | 'render'
  | 'cover'
  | 'epub'
  | 'report';

export const STAGE_ORDER: StageId[] = [
  'config',
  'resolve',
  'list',
  'detail',
  'dedupe',
  'comments',
  'classify',
  'order',
  'cover',
  'render',
  'epub',
  'report',
];

export const STAGE_TITLE: Record<StageId, string> = {
  config: '配置',
  resolve: '识别作者',
  list: '列清单',
  detail: '取正文',
  comments: '抓评论',
  dedupe: '除重',
  classify: '分类',
  order: '排序',
  render: '写 Markdown',
  cover: '做封面',
  epub: '打 EPUB',
  report: '收尾',
};

// ---------------------------------------------------------------- 日志
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  seq: number;
  at: number;
  level: LogLevel;
  /** 日志来源：host / engine:zhihu-spyder / pipeline / ui */
  source: string;
  scope?: string;
  msg: string;
  runId?: string;
  taskId?: string;
  itemId?: string;
  extra?: Record<string, unknown>;
}

// ---------------------------------------------------------------- 书籍模型
export interface BookTopic {
  name: string;
  dir: string;
  items: string[];
  kind: 'topic' | 'series';
}

export interface RankRow {
  rank: number;
  id: string;
  title: string;
  kind: ItemKind;
  voteup: number;
  comments: number;
  commentsKept: number;
  createdAt: number;
  relPath: string;
}

export interface BookMeta {
  bookTitle: string;
  subtitle: string;
  author: string;
  screenName: string;
  headline: string;
  profileUrl: string;
  archivedAt: string;
  latestAt: number;
  earliestAt: number;
  latestLabel: string;
  sortLabel: string;
  articleCount: number;
  answerCount: number;
  postCount: number;
  topicCount: number;
  years: string;
  totalVoteup: number;
  totalComments: number;
  keptComments: number;
  volume: number;
  volumeCount: number;
  topics: Array<{ name: string; count: number }>;
  ranking: RankRow[];
  profile?: AuthorProfile;
}

export interface BuildResultSummary {
  bookTitle: string;
  outputDir: string;
  itemCount: number;
  topicCount: number;
  volumes: number;
  epub: string[];
  html: string[];
  markdownIndex: string;
  bytes: number;
  warnings: string[];
  finishedAt: number;
  durationMs: number;
  /**
   * 本轮运行的引擎侧统计（Phase 0 埋点）。
   *
   * 只在结果与日志里使用；界面不展示（`itemsPerMinute` 这类派生值只进日志）。
   * 字段刻意与 `RunStatsSnapshot` 同形，但不在此处 import，避免与流水线互相依赖。
   */
  metrics?: RunMetrics;
}

/** 一轮运行的引擎统计快照。 */
export interface RunMetrics {
  /** 引擎命令调用次数（含握手、关停）。 */
  calls: number;
  /** 失败的命令调用次数。 */
  failed: number;
  /** 按命令名分组。 */
  byCmd: Record<string, number>;
  /** 命令耗时合计（毫秒，含包内睡眠）。 */
  totalMs: number;
  maxMs: number;
  /** 命令耗时 p95（最近秩）。 */
  p95Ms: number;
  /** 包内 HTTP 请求条数；旧包不上报时为 0。 */
  requests: number;
  /** 包内请求耗时合计（不含睡眠）。 */
  requestMs: number;
  /** 包内主动睡眠合计——时间归因预算的关键项。 */
  sleepMs: number;
  /** 响应体字节合计。 */
  bytes: number;
  /** 按 HTTP 状态码分组。 */
  byStatus: Record<string, number>;
  /** 按归因类别（list/detail/image/gap…）分组；旧包不上报时缺省。 */
  byKind?: Record<string, RunKindMetrics>;
}

/** 一类请求的累计事实（与宿主 `KindStats` 同形）。 */
export interface RunKindMetrics {
  requests: number;
  requestMs: number;
  sleepMs: number;
  bytes: number;
}

/** 输出历史（GUI 的「输出历史」区域读取）。 */
export interface OutputRecord {
  id: string;
  taskId: string;
  bookTitle: string;
  outputDir: string;
  createdAt: number;
  status: TaskStatus;
  message: string;
  itemCount: number;
  volumes: number;
  epub: string[];
  markdownIndex: string;
  bytes: number;
}

// ---------------------------------------------------------------- 引擎包
/** 引擎包可声明的抓取源。kernel 只认这些 id，具体怎么抓由包自己决定。 */
export type EngineSourceId =
  | 'author_answers'
  | 'author_articles'
  | 'author_liked'
  | 'author_pins'
  | 'author_activity'
  | 'question'
  | 'answer'
  | 'article'
  | 'pin'
  | 'collection'
  | 'column'
  | 'topic';

export type EngineFeature =
  | 'browser_login'
  | 'auth_status'
  | 'profile'
  | 'search'
  | 'comments'
  | 'images'
  | 'incremental'
  | 'selftest'
  /** 引擎能从已登录浏览器导出 Cookie 供 HTTP 模式使用（宿主据此决定要不要自动导入）。 */
  | 'cookie_import'
  /** 引擎支持免 Chrome 的 HTTP 抓取模式。 */
  | 'http_driver'
  /** 引擎包能做封面合成（依赖 Pillow）；没声明的包，宿主退回文字封面页。 */
  | 'cover';

/** pack.json —— 引擎包清单。 */
export interface PackManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  /** 界面上区分同类书用的短名（如「知乎」「雪球」）；不填则用 name。 */
  shortName?: string;
  /** 可识别的作者主页链接正则（在新建任务填链接时自动选引擎）。 */
  urlPatterns?: string[];
  /** 图标文件名（相对包目录，如 icon.svg）；界面在引擎卡片里展示。 */
  icon?: string;
  /** 登录按钮文案（如「登录知乎」）；不填时界面显示「登录当前引擎」。 */
  loginLabel?: string;
  /** 引擎包自带的领域分类规则（相对包目录）；书目录的 _classify_rules.json 仍优先。 */
  classifyRules?: string;
  /** 协议版本，当前只支持 1。 */
  protocol: 1;
  runtime: PackRuntime;
  capabilities: {
    sources: EngineSourceId[];
    features: EngineFeature[];
    /** 是否支持高清/原图/无图三档。 */
    imageModes?: ImageMode[];
  };
  /** 参数面板 schema：GUI 用它渲染「引擎参数」区块，新增参数不需要改前端。 */
  params?: PackParamField[];
}

export interface PackRuntime {
  /** 可执行文件占位符：{python}、{pythonDir}、{packDir}、{dataDir}。 */
  command: string[];
  /** 相对 pack 目录的 cwd；留空则用 pack 目录。 */
  cwd?: string;
  /** 握手方式：引擎监听端口并把端口写给 host（沙箱与跨平台都友好）。 */
  handshake?: 'portfile';
  /** 启动环境变量（可含占位符）。 */
  env?: Record<string, string>;
  startupTimeoutMs?: number;
}

export interface PackParamField {
  key: string;
  label: string;
  type: 'number' | 'string' | 'boolean' | 'select';
  default?: string | number | boolean;
  options?: Array<{ value: string; label: string }>;
  help?: string;
  min?: number;
  max?: number;
}

export interface PackInfo extends PackManifest {
  available: boolean;
  dir: string;
  /** 由 icon 文件生成的 data URL；没有图标时为空。 */
  iconUrl?: string;
  /** 运行环境探测结果（缺 Python / 缺 Chrome 等）。 */
  probe: {
    ok: boolean;
    python?: string;
    pythonVersion?: string;
    missing: string[];
    detail?: string;
  };
  /** 包目录里是否有 README/SKILL 说明。 */
  docs?: string[];
}

// ---------------------------------------------------------------- 引擎协议报文
export interface EngineRequest {
  id: string;
  cmd: EngineCommand;
  args?: Record<string, unknown>;
}

export type EngineCommand =
  | 'hello'
  | 'auth.status'
  | 'auth.login'
  /** 从已登录浏览器导出 Cookie 头（HTTP 模式用，免手工粘贴）。 */
  | 'auth.cookie'
  | 'profile.resolve'
  | 'source.list'
  | 'item.detail'
  | 'comments.fetch'
  | 'asset.fetch'
  /** 合成 48:69 封面图（默认「模糊延伸」），引擎包把 JPEG 写进宿主给的工作区。 */
  | 'cover.render'
  | 'selftest'
  | 'shutdown';

export type EngineEvent =
  | { id: string; t: 'log'; level: LogLevel; msg: string; at?: number; scope?: string; extra?: Record<string, unknown> }
  | { id: string; t: 'progress'; stage: string; done: number; total: number; msg?: string }
  | { id: string; t: 'item'; item: ItemRef }
  /**
   * S3：包内一条 HTTP 请求的实测事实（可选事件，协议次版本 +1）。
   *
   * 契约：必须在 `result` 之前发出；旧宿主会把它当未知事件忽略，旧包则根本不发。
   * `req` 允许只有部分字段——观测数据缺失不该让任务失败。
   */
  | {
      id: string;
      t: 'stats';
      req?: {
        ms?: number;
        sleepMs?: number;
        status?: number | string;
        bytes?: number;
        url?: string;
        kind?: string;
      };
    }
  | { id: string; t: 'result'; data: unknown }
  | { id: string; t: 'error'; code: string; message: string; detail?: string; retryable?: boolean };

// ---------------------------------------------------------------- 设置
export interface AppSettings {
  /** 数据根目录（工作区 + 输出）。 */
  dataDir: string;
  /** 作品（书籍与抓取缓存）目录；留空 = <dataDir>/output。改动立即生效。 */
  outputDir: string;
  /** Python 解释器（引擎包用）。 */
  pythonPath: string;
  /** Chrome/Edge 可执行文件；留空自动探测。 */
  chromePath: string;
  /** 知乎 Cookie（HTTP 模式用；从浏览器复制即可，免装 Chrome）。 */
  cookie: string;
  /** 可选：外部 x-zse-96 签名器命令（stdin 收 {d_c0,url}，stdout 出签名）。 */
  signerCmd: string;
  /** 全局抓取方式。 */
  fetchDriver: FetchDriver;
  /** 浏览器调试端口（与雪球插件错开）。 */
  chromeDebugPort: number;
  /** 每次请求基础间隔（秒）。 */
  requestDelay: number;
  /** 并发抓正文数量（1 最稳，2~3 更快）。 */
  detailConcurrency: number;
  /** 并发下载图片数量。 */
  imageConcurrency: number;
  /** 服务端口，0 = 自动。 */
  serverPort: number;
  /** 完成后自动打开输出目录。 */
  openOutputOnFinish: boolean;
  /** 默认图片档位。 */
  defaultImageMode: ImageMode;
  /** 启用的引擎包 id；空表示全部。 */
  enabledPacks: string[];
  /** 额外传给引擎包的环境变量（高级用法：自建镜像、签名器路径等）。 */
  packEnv?: Record<string, string>;
  /** 当前使用的引擎包 id；空则自动挑选（演示包永远排最后）。 */
  activePackId?: string;
  /** 主题：跟随系统（默认）/ 浅色 / 深色。 */
  theme: 'system' | 'light' | 'dark';
  /**
   * 用户是否亲手选过主题（内部标记，界面不显示）。
   *
   * 早期版本默认「浅色」，改默认值后老文件里的 light 会被误当成用户的选择；
   * 有这个标记才能区分「旧默认值」与「他真的选了浅色」。
   */
  themeExplicit?: boolean;
}

// ---------------------------------------------------------------- HTTP API 载荷
export interface ApiOk<T> {
  ok: true;
  data: T;
}

export interface ApiErr {
  ok: false;
  error: { code: string; message: string; detail?: string };
}

export type ApiResult<T> = ApiOk<T> | ApiErr;

export interface ServerInfo {
  version: string;
  dataDir: string;
  outputDir: string;
  packs: PackInfo[];
  settings: AppSettings;
  platform: string;
  node: string;
}

export interface DataOverview {
  taskId?: string;
  bookTitle?: string;
  profile?: AuthorProfile;
  itemCount: number;
  withComments: number;
  imageCount: number;
  imageBytes: number;
  topics: Array<{ name: string; count: number }>;
  kinds: Record<string, number>;
  /** 正文抓取失败、需要补抓的篇数。 */
  failedCount?: number;
  /** 正文完好、但本地图片文件缺失需要补回的篇数。 */
  missingImageCount?: number;
  lastUpdated?: number;
  hasStore: boolean;
}

export interface DataItemRow {
  id: string;
  kind: ItemKind;
  title: string;
  topic?: string;
  voteup: number;
  commentCount: number;
  commentsKept: number;
  createdAt: number;
  bodyLength: number;
  url: string;
  images: number;
  /** true 表示这篇正文没抓到，下次运行会自动补抓。 */
  failed?: boolean;
}
