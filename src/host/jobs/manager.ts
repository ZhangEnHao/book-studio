/**
 * 任务管理器：任务配置持久化 + 运行编排 + 运行态广播。
 *
 * 多个任务可以同时运行，但联网任务有同时上限（默认 2），离线重排版不占名额：
 * 每个任务写各自工作区，互不踩；联网任务各自持有独立引擎与运行统计。
 */
import type {
  AppSettings,
  AuthorProfile,
  BuildResultSummary,
  ItemRef,
  LogLevel,
  OutputRecord,
  RunMode,
  RunProgress,
  TaskConfig,
  TaskRuntime,
  TaskStatus,
} from '../../shared/contracts.js';
import { DEFAULT_SORT, STAGE_ORDER, STAGE_TITLE } from '../../shared/contracts.js';
import type { ConfigStore } from '../config.js';
import type { EventBus } from '../events.js';
import { LogBus, ScopedLogger } from '../logbus.js';
import { DEFAULT_STAGES } from '../pipeline/stages.js';
import { createRunStats } from '../pipeline/stats.js';
import { CancelledError, StageRegistry, type BuildState, type StageHooks } from '../pipeline/registry.js';
import { WorkspaceStore, bookRootFor, findWorkspaceByTarget, newBuildId } from '../workspace/store.js';
import { EngineSupervisor, EngineError } from '../engine/supervisor.js';
import { RequestCoordinator } from '../engine/coordinator.js';
import { loadPacks, probePack, type PackSource } from '../engine/packs.js';
import { ensureDir, exists, readJsonSync, writeJsonAtomic, writeJsonAtomicSync } from '../util/fsx.js';
import { newId } from '../util/text.js';
import { contentTypesForPack, defaultPackId, detectPackIdFromTarget, listKindsForTask, resolvePackId } from '../../shared/packs.js';
import path from 'node:path';
import { inferLegacyRuntime, normalizeStoredRuntime, scanLegacyHistory } from './run-history.js';

export interface TaskView {
  config: TaskConfig;
  runtime: TaskRuntime;
}

export interface ActiveRunRef {
  taskId: string;
  runId: string;
}

interface ActiveRun extends ActiveRunRef {
  packId: string;
  controller: AbortController;
  offline: boolean;
  browser: boolean;
  /** 归一化后的「作者 + 来源」：同一本书不能同时跑两个任务，否则写同一个工作区。 */
  workspaceKey: string;
}

/** 把「引擎 + 链接 / url_token / 昵称」归一成同一个键，拦住指向同一作者的重复任务。 */
function workspaceKeyOf(task: TaskConfig): string {
  const target = (task.target ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?[^/]+\/(?:people|u|user)\//, '')
    .replace(/[/?#].*$/, '');
  const source = task.source === 'liked' ? 'liked' : task.source === 'column' ? 'column' : 'authored';
  return `${task.packId ?? ''}|${source}|${target}`;
}

/** 同时运行的联网任务上限；离线重排版不联网，不占这个名额。 */
const MAX_PARALLEL_NETWORK_RUNS = 2;

export function createTask(partial: Partial<TaskConfig> = {}, settings?: AppSettings): TaskConfig {
  const source = partial.source === 'liked' ? 'liked' : partial.source === 'column' ? 'column' : 'authored';
  const defaultKinds: TaskConfig['kinds'] = source === 'column' ? ['article'] : ['answer', 'article'];
  return {
    id: partial.id ?? newId('task'),
    target: partial.target ?? '',
    packId: partial.packId,
    contentType: partial.contentType,
    // 读取旧任务清单时这里是 undefined：不补时间戳，否则「旧任务」会被当成刚建的
    createdAt: partial.createdAt,
    lastRunAt: partial.lastRunAt,
    fetchDriver: partial.fetchDriver,
    name: partial.name,
    authorName: partial.authorName,
    kinds: source === 'liked' ? ['answer', 'article'] : partial.kinds?.length ? partial.kinds : defaultKinds,
    source,
    sort: partial.sort?.length ? partial.sort : DEFAULT_SORT.map((rule) => ({ ...rule })),
    flat: partial.flat ?? false,
    top: partial.top ?? null,
    maxPages: partial.maxPages ?? null,
    days: partial.days ?? null,
    since: partial.since ?? null,
    until: partial.until ?? null,
    limit: partial.limit ?? null,
    withComments: partial.withComments ?? false,
    commentScan: partial.commentScan ?? 100,
    commentTop: partial.commentTop ?? 50,
    commentReplies: partial.commentReplies ?? 10,
    imageMode: partial.imageMode ?? settings?.defaultImageMode ?? 'original',
    useTaxonomy: partial.useTaxonomy ?? false,
    taxonomyPath: partial.taxonomyPath ?? null,
    incremental: partial.incremental ?? true,
    full: partial.full ?? false,
    force: partial.force ?? false,
    offline: partial.offline ?? false,
    volumeLimit: partial.volumeLimit ?? 0,
    volumeBytes: partial.volumeBytes ?? 0,
  };
}

export function taskOrderKey(task: TaskConfig): number {
  return Math.max(task.createdAt ?? 0, task.lastRunAt ?? 0);
}

/** 本轮到底算首次、增量、全量还是刷新正文：用于运行中提示与按钮文案。 */
function runModeOf(task: TaskConfig, offline: boolean, hadRunBefore: boolean): RunMode {
  if (offline) return 'offline';
  if (!hadRunBefore) return 'initial';
  if (task.full || !task.incremental) return 'full';
  if (task.force) return 'refresh';
  return 'incremental';
}

export class TaskManager {
  private tasks: TaskConfig[] = [];
  private runtimes = new Map<string, TaskRuntime>();
  private activeRuns = new Map<string, ActiveRun>();
  /** 每个任务本轮 execute 的完成信号：关闭工作台时等收尾把「已中断」落盘。 */
  private executions = new Map<string, Promise<void>>();
  /** 运行快照串行落盘，避免两个任务同时结束时互相覆盖。 */
  private runsWrite: Promise<void> = Promise.resolve();
  /** 登录/识别/预览用的共享引擎，按包分开；切换引擎不会串到另一个包上。 */
  private authSupervisors = new Map<string, EngineSupervisor>();
  /** 每个联网运行各一个引擎进程，互不共享端口文件、日志与统计。 */
  private runSupervisors = new Map<string, EngineSupervisor>();
  /** 全局节奏协调器：所有联网引擎进程共用一份请求授权与压力反馈。 */
  private coordinator: RequestCoordinator | null = null;

  constructor(
    private readonly config: ConfigStore,
    private readonly logBus: LogBus,
    private readonly events: EventBus,
  ) {
    this.tasks = readJsonSync<TaskConfig[]>(this.config.paths.tasksFile, []).map((task) => createTask(task, this.config.get()));
    this.restoreRuntimes();
    for (const task of this.tasks) {
      if (!this.runtimes.has(task.id)) this.runtimes.set(task.id, { taskId: task.id, status: 'idle' });
    }
    this.logBus.subscribe((entries) => this.events.log(entries));
  }

  /**
   * 恢复上次运行结果（重启后不再整屏「未开始」）。
   *
   * 1. 优先读 `task-runs.json`（新版本落盘的终态/结果/阶段耗时）；
   * 2. 没有快照的老任务，从输出目录回填「已完成 / 未完成」；
   * 3. 落盘时还是 running 的（上次异常退出）改成 interrupted，缓存保留可增量继续。
   */
  private restoreRuntimes(): void {
    const raw = readJsonSync<Record<string, unknown>>(this.config.paths.runsFile, {});
    const saved = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const needsScan = this.tasks.some((task) => {
      const entry = saved[task.id];
      return !entry || typeof entry !== 'object' || (entry as { status?: unknown }).status === 'running';
    });
    const history = needsScan ? scanLegacyHistory(this.config.paths.outputDir) : null;
    let restored = 0;
    for (const task of this.tasks) {
      const loaded = normalizeStoredRuntime(task.id, saved[task.id], {
        cachedItems: history?.workspaces.get(task.id)?.items,
      });
      if (loaded) {
        this.runtimes.set(task.id, loaded);
        restored += 1;
        continue;
      }
      const inferred = history ? inferLegacyRuntime(task, history) : null;
      if (inferred) {
        this.runtimes.set(task.id, inferred);
        restored += 1;
      }
    }
    if (restored) {
      try {
        writeJsonAtomicSync(this.config.paths.runsFile, this.runtimeSnapshot(), 2);
      } catch (error) {
        this.logBus.append('warn', `保存任务运行状态失败：${(error as Error).message}`, { source: 'host' });
      }
    }
  }

  /** 只保留仍然存在的任务、且真正跑过一次的运行快照。 */
  private runtimeSnapshot(): Record<string, TaskRuntime> {
    const out: Record<string, TaskRuntime> = {};
    for (const task of this.tasks) {
      const runtime = this.runtimes.get(task.id);
      if (!runtime || runtime.status === 'idle') continue;
      out[task.id] = runtime;
    }
    return out;
  }

  private persistRuns(): Promise<void> {
    let payload: Record<string, TaskRuntime>;
    try {
      payload = JSON.parse(JSON.stringify(this.runtimeSnapshot())) as Record<string, TaskRuntime>;
    } catch {
      payload = {};
    }
    const write = this.runsWrite
      .then(() => writeJsonAtomic(this.config.paths.runsFile, payload, 2))
      .catch((error: unknown) => {
        this.logBus.append('warn', `保存任务运行状态失败：${(error as Error).message}`, { source: 'host' });
      });
    this.runsWrite = write;
    return write;
  }

  // ---------------------------------------------------------------- 任务 CRUD
  list(): TaskView[] {
    // 新任务、刚重新运行的任务在前：任务一多，排在末尾就得每次拉滚动条去找。
    // 老版本清单两个时间戳都没有（都是 0），稳定排序让它们保持原相对顺序。
    return [...this.tasks]
      .sort((a, b) => taskOrderKey(b) - taskOrderKey(a))
      .map((task) => ({
        config: task,
        runtime: this.runtimes.get(task.id) ?? { taskId: task.id, status: 'idle' },
      }));
  }

  get(taskId: string): TaskConfig | undefined {
    return this.tasks.find((task) => task.id === taskId);
  }

  runtimeOf(taskId: string): TaskRuntime {
    return this.runtimes.get(taskId) ?? { taskId, status: 'idle' };
  }

  async save(partial: Partial<TaskConfig> & { id?: string }): Promise<TaskConfig> {
    const existing = partial.id ? this.get(partial.id) : undefined;
    const settings = this.config.get();
    const merged = { ...existing, ...partial, id: existing?.id ?? partial.id };
    const packs = loadPacks([this.config.paths.packsDir, this.config.paths.userPacksDir]);
    const detected = detectPackIdFromTarget(merged.target, packs.map((pack) => pack.manifest));
    if (!merged.packId) merged.packId = pickPack(packs, settings, partial.packId)?.manifest.id;
    const currentPack = packs.find((pack) => pack.manifest.id === merged.packId);
    // 当前引擎没有站点链接声明（测试夹具/演示包）时，不让链接识别顶掉它
    const canAutoDetect = !currentPack || (currentPack.manifest.urlPatterns?.length ?? 0) > 0;
    // 粘贴新链接时按链接认领引擎；用户显式指定 packId 时尊重手动选择
    if (!partial.packId && canAutoDetect && detected && detected !== merged.packId) {
      merged.packId = detected;
      const type = contentTypesForPack(packs.find((pack) => pack.manifest.id === detected)!.manifest)[0];
      if (type) {
        merged.contentType = type.id;
        merged.kinds = [...type.kinds];
        merged.source = type.source;
      }
    }
    const next = createTask(merged, settings);
    const index = this.tasks.findIndex((task) => task.id === next.id);
    if (index === -1) {
      // 新建任务才写创建时间；编辑旧任务保持原值（否则改一次参数就跳到列表最前）
      if (!next.createdAt) next.createdAt = Date.now();
      this.tasks.push(next);
    } else {
      this.tasks[index] = next;
    }
    if (!this.runtimes.has(next.id)) this.runtimes.set(next.id, { taskId: next.id, status: 'idle' });
    await this.persist();
    this.emitState();
    return next;
  }

  async remove(taskId: string): Promise<void> {
    if (this.activeRuns.has(taskId)) {
      this.cancel(taskId);
    }
    this.tasks = this.tasks.filter((task) => task.id !== taskId);
    this.runtimes.delete(taskId);
    await this.persist();
    await this.persistRuns();
    this.emitState();
  }

  private async persist(): Promise<void> {
    await writeJsonAtomic(this.config.paths.tasksFile, this.tasks, 2);
  }

  snapshot(): { tasks: TaskView[]; activeRuns: ActiveRunRef[] } {
    const activeRuns: ActiveRunRef[] = [...this.activeRuns.values()].map(({ taskId, runId }) => ({ taskId, runId }));
    return { tasks: this.list(), activeRuns };
  }

  emitState(): void {
    this.events.state(this.snapshot());
  }

  // ---------------------------------------------------------------- 引擎
  /** 全局功能（登录/识别/自检）用的引擎：可按 packId 指定，缺省跟随设置页。 */
  async ensureSupervisor(packId?: string): Promise<EngineSupervisor> {
    const settings = this.config.get();
    const packs = loadPacks([this.config.paths.packsDir, this.config.paths.userPacksDir]);
    const pack = pickPack(packs, settings, packId);
    if (!pack) throw new EngineError('NO_PACK', '没有找到任何引擎包（packs/ 目录为空）');
    const existing = this.authSupervisors.get(pack.manifest.id);
    if (existing) return existing;
    const supervisor = await this.createSupervisor(pack, settings);
    this.authSupervisors.set(pack.manifest.id, supervisor);
    return supervisor;
  }

  /** 为一次任务运行创建独立引擎实例（独立端口文件、日志、进程与统计）。 */
  private async createRunSupervisor(runId: string, packId?: string): Promise<EngineSupervisor> {
    const settings = this.config.get();
    const packs = loadPacks([this.config.paths.packsDir, this.config.paths.userPacksDir]);
    const pack = pickPack(packs, settings, packId);
    if (!pack) throw new EngineError('NO_PACK', '没有找到任何引擎包（packs/ 目录为空）');
    return this.createSupervisor(pack, settings, runId, true);
  }

  private async ensureCoordinator(): Promise<RequestCoordinator> {
    if (this.coordinator) return this.coordinator;
    const coordinator = new RequestCoordinator({
      initialMs: Math.round((this.config.get().requestDelay ?? 2) * 1000),
    });
    await coordinator.start();
    this.coordinator = coordinator;
    return coordinator;
  }

  private async createSupervisor(
    pack: PackSource,
    settings: AppSettings,
    instanceId?: string,
    withCoordinator = false,
  ): Promise<EngineSupervisor> {
    const probed = await probePack(pack, settings);
    // 设置里配置的额外环境变量覆盖到包上（自建镜像/签名器等高级用法）
    if (settings.packEnv && Object.keys(settings.packEnv).length) {
      probed.runtime = { ...probed.runtime, env: { ...(probed.runtime.env ?? {}), ...settings.packEnv } };
    }
    return new EngineSupervisor({
      pack: probed,
      settings,
      dataDir: this.config.paths.dataDir,
      runtimeDir: this.config.paths.runDir,
      logger: new ScopedLogger(this.logBus, { source: `engine:${pack.manifest.id}`, scope: 'supervisor' }),
      instanceId,
      extraEnv: withCoordinator
        ? { ...(await this.ensureCoordinator()).env(), ZHIHU_STUDIO_RUN_ID: instanceId ?? '' }
        : undefined,
    });
  }

  engineStatus(): ReturnType<EngineSupervisor['status']> | null {
    return [...this.authSupervisors.values()][0]?.status() ?? [...this.runSupervisors.values()][0]?.status() ?? null;
  }

  /** 与引擎包 adapter._want_mode 保持一致：决定这次运行会不会占用浏览器。 */
  private isBrowserMode(task: TaskConfig, settings: AppSettings, pack?: PackSource): boolean {
    // 声明了浏览器登录但没有 HTTP 驱动的引擎只能用浏览器；
    // 两者都没声明的测试/演示包沿用旧的 Cookie 判定，避免把 HTTP 测试全判成浏览器模式
    if (pack) {
      const features = pack.manifest.capabilities.features;
      if (!features.includes('http_driver') && features.includes('browser_login')) return true;
    }
    const driver = task.fetchDriver ?? settings.fetchDriver ?? 'auto';
    if (driver === 'browser') return true;
    if (driver === 'http') return false;
    return !(settings.cookie ?? '').trim();
  }

  /**
   * 登录 / 检查登录态：日志通过 SSE 实时进界面。
   *
   * 登录成功后**自动**把浏览器里的 Cookie 接进设置并重启引擎，用户不需要再做任何事。
   * 为什么必须重启：Cookie 是启动引擎进程时经环境变量传下去的，
   * 不重启的话引擎一直按「没有 Cookie」跑浏览器模式——这正是之前「导入了却不生效」的原因。
   */
  async login(options?: { timeoutMs?: number; packId?: string }): Promise<{ loggedIn: boolean; name: string }> {
    const packId = options?.packId;
    const targetPack = pickPack(loadPacks([this.config.paths.packsDir, this.config.paths.userPacksDir]), this.config.get(), packId);
    if ([...this.activeRuns.values()].some((run) => run.browser && run.packId === targetPack?.manifest.id)) {
      throw new Error('该引擎有任务正在使用浏览器运行，请先等它结束或取消后再登录');
    }
    const supervisor = await this.ensureSupervisor(packId);
    const logger = new ScopedLogger(this.logBus, { source: 'engine', scope: 'auth' });
    const client = await supervisor.ensureReady();
    const result = await client.call<{ loggedIn?: boolean; name?: string }>(
      'auth.login',
      { timeoutMs: options?.timeoutMs ?? 300000 },
      { idleTimeoutMs: 0 },
    );
    logger.info(result?.loggedIn ? `已登录：${result.name ?? ''}` : '未检测到登录态');
    if (result?.loggedIn) {
      const imported = await this.importCookieFromBrowser(packId).catch(() => ({ ok: false, cookie: '', note: '' }));
      if (imported.ok) logger.info('已自动接入登录凭据，后续抓取将走 HTTP 模式（更快）');
    }
    return { loggedIn: Boolean(result?.loggedIn), name: result?.name ?? '' };
  }

  async authStatus(packId?: string): Promise<{ loggedIn: boolean; name: string }> {
    const supervisor = await this.ensureSupervisor(packId);
    const client = await supervisor.ensureReady();
    const result = await client.call<{ loggedIn?: boolean; name?: string }>('auth.status', {}, { idleTimeoutMs: 120000 });
    return { loggedIn: Boolean(result?.loggedIn), name: result?.name ?? '' };
  }

  /**
   * 从已登录的浏览器导出 Cookie，直接写进设置，供 HTTP 模式使用。
   *
   * 用户明确不要「F12 手工粘贴」这条路；登录本来就要扫码一次，
   * 把登录产生的 Cookie 自动接上，是他能接受的最省事形态。
   * 导出为空时**不覆盖**已有设置，避免一次失败把可用的 Cookie 清掉。
   */
  async importCookieFromBrowser(packId?: string): Promise<{ ok: boolean; cookie: string; note: string }> {
    const supervisor = await this.ensureSupervisor(packId);
    const logger = new ScopedLogger(this.logBus, { source: 'engine', scope: 'auth' });
    const client = await supervisor.ensureReady();
    let result: { cookie?: string; loggedIn?: boolean; note?: string };
    try {
      result = await client.call<{ cookie?: string; loggedIn?: boolean; note?: string }>(
        'auth.cookie',
        {},
        { idleTimeoutMs: 120000 },
      );
    } catch (error) {
      if ((error as { code?: string }).code === 'UNKNOWN_COMMAND') {
        return { ok: false, cookie: '', note: '当前引擎不需要从浏览器导出 Cookie' };
      }
      throw error;
    }
    const cookie = (result?.cookie ?? '').trim();
    const note = result?.note ?? '';
    if (!cookie) {
      logger.warn(`未能从浏览器导出 Cookie：${note || '原因未知'}`);
      return { ok: false, cookie: '', note: note || '未能从浏览器导出 Cookie' };
    }
    this.config.update({ cookie });
    logger.info(`已从浏览器导入 Cookie（${cookie.length} 字节），HTTP 模式可用`);
    // 只重启登录/识别用的引擎，不掐断正在跑的任务；新任务启动时会读到新凭据
    await supervisor.restart().catch(() => undefined);
    return { ok: true, cookie, note };
  }

  async selftest(packId?: string): Promise<unknown> {
    const supervisor = await this.ensureSupervisor(packId);
    const client = await supervisor.ensureReady();
    return client.call('selftest', {}, { idleTimeoutMs: 120000 });
  }

  /** 识别链接：解析成作者资料（界面「识别链接」按钮）。 */
  async recognize(target: string, packId?: string): Promise<AuthorProfile> {
    const packs = loadPacks([this.config.paths.packsDir, this.config.paths.userPacksDir]);
    const resolvedPackId = packId || detectPackIdFromTarget(target, packs.map((pack) => pack.manifest)) || undefined;
    const supervisor = await this.ensureSupervisor(resolvedPackId);
    const client = await supervisor.ensureReady();
    const result = await client.call<{ profile?: AuthorProfile } | AuthorProfile>('profile.resolve', { target });
    const profile = (result as { profile?: AuthorProfile }).profile ?? (result as AuthorProfile);
    if (!profile?.token) throw new Error('没解析出作者，检查链接是否有效或是否已登录');
    return profile;
  }

  /** 预览清单：只翻列表，不抓正文。 */
  async preview(taskId: string): Promise<{ items: ItemRef[]; kinds: Record<string, number> }> {
    const task = this.get(taskId);
    if (!task) throw new Error('任务不存在');
    const supervisor = await this.ensureSupervisor(task.packId);
    const client = await supervisor.ensureReady();
    const profileResult = await client.call<{ profile?: AuthorProfile } | AuthorProfile>('profile.resolve', {
      target: task.target,
    });
    const profile = (profileResult as { profile?: AuthorProfile }).profile ?? (profileResult as AuthorProfile);
    const items: ItemRef[] = [];
    const kinds: Record<string, number> = {};
    const settings = this.config.get();
    const packs = loadPacks([this.config.paths.packsDir, this.config.paths.userPacksDir]);
    const pack = pickPack(packs, settings, task.packId);
    const listKinds = listKindsForTask(task, pack?.manifest);
    for (const kind of listKinds) {
      for await (const event of client.stream('source.list', {
        target: profile.token,
        kind,
        source: task.source,
        maxPages: task.maxPages ?? null,
        full: false,
      })) {
        if (event.t !== 'item') continue;
        items.push(event.item);
        const actualKind = kind === 'liked' || kind === 'column' ? String(event.item.kind || '') : kind;
        kinds[actualKind] = (kinds[actualKind] ?? 0) + 1;
      }
    }
    items.sort((a, b) => (b.voteup ?? 0) - (a.voteup ?? 0));
    return { items, kinds };
  }

  // ---------------------------------------------------------------- 运行
  isBusy(): boolean {
    return this.activeRuns.size > 0;
  }

  async start(taskId: string, overrides: Partial<TaskConfig> = {}): Promise<{ runId: string }> {
    const base = this.get(taskId);
    if (!base) throw new Error('任务不存在');
    if (this.activeRuns.has(taskId)) {
      throw new Error(`这个任务已经在运行（${taskId}），请等它结束或先取消`);
    }
    const settings = this.config.get();
    const packs = loadPacks([this.config.paths.packsDir, this.config.paths.userPacksDir]);
    const effectivePack = pickPack(packs, settings, overrides.packId ?? base.packId);
    const offline = Boolean(overrides.offline ?? base.offline);
    const browser = !offline && this.isBrowserMode(
      createTask({ ...base, packId: effectivePack?.manifest.id ?? base.packId, ...overrides, id: base.id }, settings),
      settings,
      effectivePack,
    );
    if (!offline) {
      const networkRuns = [...this.activeRuns.values()].filter((run) => !run.offline);
      const engineId = effectivePack?.manifest.id ?? base.packId ?? '';
      // 浏览器争用按引擎算：雪球与知乎各用各的浏览器配置，不必互相排队
      if (browser && networkRuns.some((run) => run.browser && run.packId === engineId)) {
        throw new Error('同一个引擎的浏览器模式一次只运行一个任务，请等其它任务结束或先取消');
      }
      if (!browser && networkRuns.some((run) => run.browser && run.packId === engineId)) {
        throw new Error('该引擎有任务正在使用浏览器运行，请等它结束或先取消');
      }
      if (networkRuns.length >= MAX_PARALLEL_NETWORK_RUNS) {
        throw new Error(`同时最多运行 ${MAX_PARALLEL_NETWORK_RUNS} 个联网任务，请等其中一个结束或先取消`);
      }
    }
    // 重新运行的任务回到列表最前（和新建任务一样），并落盘：重启后顺序还在。
    // 只记「最近运行时间」，不动 createdAt，也不把 overrides 里的临时参数写进配置。
    const hadRunBefore = this.runtimeOf(taskId).status !== 'idle' || Boolean(base.lastRunAt);
    const bumped: TaskConfig = { ...base, lastRunAt: Date.now() };
    const bumpedIndex = this.tasks.findIndex((task) => task.id === taskId);
    this.tasks[bumpedIndex] = bumped;
    await this.persist();
    const task = createTask({ ...bumped, ...overrides, id: base.id }, settings);
    const mode = runModeOf(task, offline, hadRunBefore);
    const workspaceKey = workspaceKeyOf(task);
    if ([...this.activeRuns.values()].some((run) => run.workspaceKey === workspaceKey)) {
      throw new Error('这本书已经在生成中（另一个任务指向同一作者），请等它结束或先取消');
    }
    const runId = newId('run');
    const controller = new AbortController();
    this.activeRuns.set(taskId, {
      taskId,
      runId,
      packId: effectivePack?.manifest.id ?? base.packId ?? '',
      controller,
      offline,
      browser,
      workspaceKey,
    });
    const startedAt = Date.now();
    this.setRuntime(taskId, { taskId, status: 'running', runId, mode, startedAt, message: '开始运行' });
    await this.persistRuns();
    this.emitState();

    // 后台跑，立即返回 runId，界面用 SSE 看进度
    const execution = this.execute(task, runId, controller, startedAt)
      .catch((error) => {
        const message = error instanceof Error ? error.message : String(error);
        this.logBus.append('error', `任务执行异常：${message}`, { source: 'pipeline', runId, taskId });
      })
      .finally(() => {
        if (this.runtimes.get(taskId)?.status !== 'running') this.executions.delete(taskId);
      });
    this.executions.set(taskId, execution);

    return { runId };
  }

  private async execute(
    task: TaskConfig,
    runId: string,
    controller: AbortController,
    startedAt: number,
  ): Promise<void> {
    const settings = this.config.get();
    const mode = this.runtimeOf(task.id).mode;
    const logger = new ScopedLogger(this.logBus, { source: 'pipeline', runId, taskId: task.id }, false);
    const progressByStage = new Map<string, RunProgress>();
    let currentStage = 'config';

    const state: BuildState = {
      task: { ...task },
      settings,
      logger,
      engine: null,
      outputDir: this.config.paths.outputDir,
      legacyPackId: defaultPackId(loadPacks([this.config.paths.packsDir, this.config.paths.userPacksDir]).map((entry) => entry.manifest)),
      items: [],
      pending: [],
      topics: [],
      warnings: [],
      offline: Boolean(task.offline),
      stats: { fetched: 0, cached: 0, skipped: 0, failed: 0, commentFetched: 0, commentCached: 0 },
      cancelled: false,
    };

    const publishProgress = (): void => {
      const progress = progressByStage.get(currentStage);
      if (!progress) return;
      const runtime = this.runtimeOf(task.id);
      // 同时带上本轮全部阶段：运行中刷新页面也能看到已经跑完的节点用了多久
      const stages = [...progressByStage.values()];
      this.runtimes.set(task.id, { ...runtime, progress, stages });
      this.events.progress({ taskId: task.id, runId, progress, stages });
    };

    const hooks: StageHooks = {
      report: (status, options = {}) => {
        const stage = currentStage as (typeof STAGE_ORDER)[number];
        const message = options.message ?? '';
        const previous = progressByStage.get(stage);
        progressByStage.set(stage, {
          runId,
          taskId: task.id,
          stage,
          stageTitle: STAGE_TITLE[stage] ?? stage,
          status,
          done: options.done ?? previous?.done ?? 0,
          total: options.total ?? previous?.total ?? 0,
          message,
          updatedAt: Date.now(),
          // 「开始」时记起点（界面据此显示实时耗时），结束时把真实耗时钉住
          startedAt: status === 'start' ? Date.now() : previous?.startedAt,
          elapsedMs: options.elapsedMs ?? (status === 'start' ? undefined : previous?.elapsedMs),
        } as RunProgress);
        publishProgress();
        if (status === 'success' || status === 'failure' || status === 'partial') {
          logger.write(
            status === 'failure' ? 'error' : status === 'partial' ? 'warn' : 'info',
            `【${STAGE_TITLE[stage] ?? stage}】${message || status}`,
            { stage },
          );
        }
      },
      signal: controller.signal,
      isCancelled: () => controller.signal.aborted,
      throwIfCancelled: () => {
        if (controller.signal.aborted) throw new CancelledError();
      },
    };

    const registry = new StageRegistry(DEFAULT_STAGES);

    // Phase 0：本轮引擎统计挂在本轮专属 supervisor 上，由 EngineClient 统一记账——
    // 多任务同时运行时，各自的统计不会互相覆盖。
    const runStats = createRunStats();
    try {
      const chosen = pickPack(loadPacks([this.config.paths.packsDir, this.config.paths.userPacksDir]), settings, task.packId);
      // 把包目录一并交给分类阶段，pack.json 声明的 classifyRules 才能解析；
      // 只传 manifest 会丢掉 dir，导致包级规则静默回退到全局规则。
      state.pack = chosen ? { ...chosen.manifest, dir: chosen.dir } : undefined;
      state.coverPy = chosen ? path.join(chosen.dir, 'cover.py') : undefined;
      if (!task.offline) {
        const supervisor = await this.createRunSupervisor(runId, task.packId);
        supervisor.stats = runStats;
        this.runSupervisors.set(runId, supervisor);
        state.engine = (await supervisor.ensureReady()) as BuildState['engine'];
      }
      await registry.run(state, hooks, (stage) => {
        currentStage = stage.id;
        logger.info(`▶ 阶段：${STAGE_TITLE[stage.id] ?? stage.id}`, { stage: stage.id });
      });

      const finishedAt = Date.now();
      const metrics = runStats.snapshot();
      const summary: BuildResultSummary = {
        ...(state.result as BuildResultSummary),
        warnings: state.warnings,
        finishedAt,
        durationMs: finishedAt - startedAt,
        metrics,
      };
      // 归因预算：这几项决定「还能快多少」，所以每条都写进日志（界面不展示）
      const seconds = Math.max(0.001, (finishedAt - startedAt) / 1000);
      const perMinute = (summary.itemCount ?? 0) / seconds * 60;
      const kindLabel: Record<string, string> = {
        list: '列表',
        detail: '正文',
        image: '图片',
        comment: '评论',
        profile: '资料',
        gap: '翻页等待',
        other: '其他',
      };
      const kinds = Object.entries(metrics.byKind ?? {});
      const requestParts = kinds
        .filter(([kind, bucket]) => kind !== 'gap' && bucket.requests > 0)
        .map(
          ([kind, bucket]) =>
            `${kindLabel[kind] ?? kind} ${bucket.requests} 条 ${(bucket.requestMs / 1000).toFixed(1)}s`,
        );
      const gapMs = kinds
        .filter(([kind]) => kind === 'gap')
        .reduce((sum, [, bucket]) => sum + bucket.sleepMs, 0);
      const requestSleepMs = Math.max(0, metrics.sleepMs - gapMs);
      const requestBreakdown = requestParts.length ? `（${requestParts.join(' · ')}）` : '';
      const sleepBreakdown = gapMs > 0
        ? `（其中翻页等待 ${(gapMs / 1000).toFixed(1)}s${requestSleepMs > 0 ? `，请求间等待 ${(requestSleepMs / 1000).toFixed(1)}s` : ''}）`
        : '';
      logger.info(
        `统计：命令 ${metrics.calls} 次（失败 ${metrics.failed}）· 请求 ${metrics.requests} 条${requestBreakdown}`
          + ` · 包内睡眠 ${(metrics.sleepMs / 1000).toFixed(1)}s${sleepBreakdown}`
          + ` · 请求耗时 ${(metrics.requestMs / 1000).toFixed(1)}s`
          + ` · ${perMinute.toFixed(1)} 篇/分钟`,
        { stage: 'report' },
      );
      // 输出历史
      const root = state.store?.root;
      if (root) {
        const record: OutputRecord = {
          id: newBuildId(),
          taskId: task.id,
          bookTitle: summary.bookTitle ?? task.name ?? task.target,
          outputDir: summary.outputDir ?? root,
          createdAt: finishedAt,
          status: state.warnings.length ? 'partial' : 'success',
          message: `${summary.itemCount} 篇 · ${summary.volumes} 卷 · ${summary.warnings.length} 条提示`,
          itemCount: summary.itemCount,
          volumes: summary.volumes,
          epub: summary.epub ?? [],
          markdownIndex: summary.markdownIndex ?? '',
          bytes: summary.bytes ?? 0,
        };
        await state.store?.appendBuild(record);
      }
      this.setRuntime(task.id, {
        taskId: task.id,
        status: state.warnings.length ? 'partial' : 'success',
        runId,
        mode,
        startedAt,
        finishedAt,
        message: state.riskControlStopped
          ? `已因疑似风控提前停止：${summary.itemCount} 篇 / ${summary.volumes} 卷；稍后重跑会自动补抓失败项`
          : `完成：${summary.itemCount} 篇 / ${summary.volumes} 卷`,
        result: summary,
        progress: progressByStage.get('report') ?? progressByStage.get(currentStage as never),
        stages: [...progressByStage.values()],
      });
      await this.persistRuns();
      logger.info(
        `✅ 完成：${summary.itemCount} 篇 · ${summary.topicCount} 个主题 · ${summary.volumes} 卷 · ${Math.round(
          (finishedAt - startedAt) / 1000,
        )}s`,
      );
      if (state.warnings.length) {
        for (const warning of state.warnings) logger.warn(warning);
      }
      if (settings.openOutputOnFinish && summary.outputDir) {
        this.events.toast(`已生成：${summary.outputDir}`);
      }
    } catch (error) {
      const cancelled = error instanceof CancelledError || controller.signal.aborted;
      const interrupted = cancelled && controller.signal.reason === 'shutdown';
      const message = error instanceof Error ? error.message : String(error);
      const status: TaskStatus = interrupted ? 'interrupted' : cancelled ? 'cancelled' : 'failure';
      this.setRuntime(task.id, {
        taskId: task.id,
        status,
        runId,
        mode,
        startedAt,
        finishedAt: Date.now(),
        message: interrupted
          ? '上次运行被中断（工作台已关闭），已抓到的缓存保留，可继续增量更新'
          : cancelled
            ? '已取消，已抓到的缓存保留'
            : message,
        progress: progressByStage.get(currentStage as never),
        stages: [...progressByStage.values()],
      });
      await this.persistRuns();
      if (interrupted) logger.warn('任务已中断（工作台关闭，缓存保留，下次接着跑）');
      else if (cancelled) logger.warn('任务已取消（缓存保留，下次接着跑）');
      else logger.error(`❌ 任务失败：${message}`);
    } finally {
      this.activeRuns.delete(task.id);
      const supervisor = this.runSupervisors.get(runId);
      if (supervisor) {
        this.runSupervisors.delete(runId);
        await supervisor.stop().catch(() => undefined);
      }
      await this.coordinator?.releaseRun(runId).catch(() => undefined);
      this.emitState();
    }
  }

  private setRuntime(taskId: string, runtime: TaskRuntime): void {
    this.runtimes.set(taskId, runtime);
  }

  cancel(taskId: string): boolean {
    const active = this.activeRuns.get(taskId);
    if (!active) return false;
    active.controller.abort('cancelled');
    this.logBus.append('warn', '收到取消请求，正在收尾…', {
      source: 'pipeline',
      taskId,
      runId: active.runId,
    });
    return true;
  }

  /** 数据浏览：读取某个任务对应的工作区。 */
  async workspaceFor(taskId: string): Promise<WorkspaceStore | null> {
    const task = this.get(taskId);
    if (!task) return null;
    return findWorkspaceByTarget(this.config.paths.outputDir, task.target, { source: task.source, packId: task.packId });
  }

  /**
   * 任务对应的产物目录（任务行「打开目录」用）。
   *
   * 顺序：
   * 1. 本次运行记下的 outputDir（最准：带分卷/自定义产物目录都对）；
   * 2. 输出目录里 target/token/昵称 与任务**精确匹配**的工作区（重启后靠它）；
   * 3. 目录已按作者昵称建好、但还没写 source.json 的情况。
   *
   * 找不到就返回 null：界面提示「先跑一次生成」，绝不退回到「随便开一个目录」。
   */
  async outputDirFor(taskId: string): Promise<string | null> {
    const task = this.get(taskId);
    if (!task) return null;

    const last = this.runtimeOf(taskId).result?.outputDir;
    if (last && exists(last)) return last;

    const store = await findWorkspaceByTarget(this.config.paths.outputDir, task.target, {
      fallbackSingle: false,
      source: task.source,
      packId: task.packId,
    });
    if (store && exists(store.root)) return store.root;

    const author = (task.authorName ?? '').trim();
    if (author) {
      const id = (task.target ?? '').split(/[/?#]/).filter(Boolean).pop() ?? '';
      const guessed = bookRootFor(this.config.paths.outputDir, author, task.source, /^\d+$/.test(id) ? id : '');
      if (exists(guessed)) return guessed;
    }
    return null;
  }

  async shutdown(): Promise<void> {
    // 先中止并把每个运行的终态（「已中断」）落盘，再停引擎：否则 process.exit 会抢在 catch 之前，
    // 下次启动会看到上次仍是「运行中」。最多等 4 秒，引擎卡死也不能拖住退出。
    for (const active of this.activeRuns.values()) active.controller.abort('shutdown');
    await waitForExecutions([...this.executions.values()], 4000);
    this.executions.clear();
    await Promise.all([...this.runSupervisors.values()].map((supervisor) => supervisor.stop()));
    this.runSupervisors.clear();
    await Promise.all([...this.authSupervisors.values()].map((supervisor) => supervisor.stop()));
    this.authSupervisors.clear();
    await this.coordinator?.close();
    this.coordinator = null;
  }
}

async function waitForExecutions(executions: Promise<void>[], timeoutMs: number): Promise<void> {
  if (!executions.length) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    timer.unref?.();
    Promise.allSettled(executions).then(finish, finish);
  });
}

/**
 * 选哪个引擎包：
 * 1. 设置里显式指定 → 用它；
 * 2. 设置里启用的列表 → 用第一个；
 * 3. 否则优先真实引擎（id 不以 demo 开头），演示包排最后。
 *
 * 这条规则是为了避免「装了个演示包，结果真实抓取被它接管」这种事故。
 */
function pickPack(packs: PackSource[], settings: AppSettings, explicitId?: string): PackSource | undefined {
  if (!packs.length) return undefined;
  if (explicitId) {
    const hit = packs.find((pack) => pack.manifest.id === explicitId);
    if (hit) return hit;
  }
  const active = settings.activePackId?.trim();
  if (active) {
    const hit = packs.find((pack) => pack.manifest.id === active);
    if (hit) return hit;
  }
  if (settings.enabledPacks?.length) {
    const hit = packs.find((pack) => settings.enabledPacks.includes(pack.manifest.id));
    if (hit) return hit;
  }
  const fallbackId = resolvePackId(packs.map((pack) => pack.manifest), settings.activePackId);
  return packs.find((pack) => pack.manifest.id === fallbackId);
}

export function ensureOutputDir(config: ConfigStore): string {
  return ensureDir(config.paths.outputDir);
}

export type { LogLevel };
