/** 前端状态容器：极简发布订阅 + 日志环形缓冲。 */
import type { LogEntry, RunProgress, ServerInfo, TaskConfig, TaskRuntime } from '../shared/contracts.js';
import type { TaskSnapshot } from './api.js';

export interface LogFilter {
  minLevel: 'debug' | 'info' | 'warn' | 'error';
  source: string;
  /** 只看某个任务的日志（含引擎侧带 taskId 的日志）；空串表示全部。 */
  taskId: string;
  text: string;
  followCurrent: boolean;
}

export interface AppState {
  info?: ServerInfo;
  tasks: TaskSnapshot;
  progress: Map<string, RunProgress>;
  /** 每个任务本轮各阶段的最后一条进度（含耗时）。 */
  stages: Map<string, RunProgress[]>;
  logs: LogEntry[];
  logCounts: Record<string, number>;
  connected: boolean;
  selectedTaskId?: string;
  filter: LogFilter;
  lastSeq: number;
  busy: boolean;
}

const LOG_CAPACITY = 6000;

export class Store {
  state: AppState = {
    tasks: { tasks: [], activeRuns: [] },
    progress: new Map(),
    stages: new Map(),
    logs: [],
    logCounts: { debug: 0, info: 0, warn: 0, error: 0 },
    connected: false,
    filter: { minLevel: 'info', source: '', text: '', taskId: '', followCurrent: false },
    lastSeq: 0,
    busy: false,
  };

  private listeners = new Set<(state: AppState) => void>();
  private logListeners = new Set<(entries: LogEntry[]) => void>();
  /** 每个任务上一次见到的运行 id：换 id 就是新一轮，旧进度不能带过去。 */
  private activeRunIds = new Map<string, string>();

  subscribe(fn: (state: AppState) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onLog(fn: (entries: LogEntry[]) => void): () => void {
    this.logListeners.add(fn);
    return () => this.logListeners.delete(fn);
  }

  private emit(): void {
    for (const listener of this.listeners) listener(this.state);
  }

  set(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  setInfo(info: ServerInfo): void {
    this.set({ info });
  }

  setTasks(snapshot: TaskSnapshot): void {
    const progress = new Map(this.state.progress);
    const stages = new Map(this.state.stages);
    const nextRunIds = new Map<string, string>();
    for (const run of snapshot.activeRuns) {
      nextRunIds.set(run.taskId, run.runId);
      if (run.runId !== this.activeRunIds.get(run.taskId)) {
        // 同一个任务重新运行：先清掉上一轮的进度与阶段耗时，
        // 否则新一轮开头会先闪一下上轮的 100%，阶段标签也还挂着旧耗时。
        // 快照里若已带上本轮进度，下面的循环会立刻补回来。
        progress.delete(run.taskId);
        stages.delete(run.taskId);
      }
    }
    this.activeRunIds = nextRunIds;
    for (const entry of snapshot.tasks) {
      if (entry.runtime?.progress) progress.set(entry.config.id, entry.runtime.progress);
      // 服务端在快照里带了本轮全部阶段：刷新页面/重连后阶段耗时不会凭空消失
      if (entry.runtime?.stages?.length) stages.set(entry.config.id, entry.runtime.stages);
    }
    const selected = this.state.selectedTaskId ?? snapshot.tasks[0]?.config.id;
    this.set({ tasks: snapshot, progress, stages, selectedTaskId: selected });
  }

  /**
   * 就地更新一条任务（保存/识别之后立刻反映到界面）。
   *
   * 不等下一次 `/api/tasks` 拉取：保存成功后列表标题要马上变，
   * 否则用户会看到「配置里已经改了、列表还是旧名字」——这正是之前的错位。
   */
  upsertTask(config: TaskConfig): void {
    const tasks = this.state.tasks.tasks;
    const index = tasks.findIndex((entry) => entry.config.id === config.id);
    const nextTasks =
      index === -1
        ? // 新任务排最前：和服务端 `list()` 的「新任务在前」保持一致，
          // 否则保存完这一瞬间它还在列表末尾，用户要拉滚动条才看得到
          [{ config, runtime: { taskId: config.id, status: 'idle' as const } }, ...tasks]
        : tasks.map((entry, position) => (position === index ? { ...entry, config } : entry));
    this.set({
      tasks: { tasks: nextTasks, activeRuns: this.state.tasks.activeRuns },
      selectedTaskId: this.state.selectedTaskId ?? config.id,
    });
  }

  setProgress(taskId: string, progress: RunProgress, stages?: RunProgress[]): void {
    const next = new Map(this.state.progress);
    next.set(taskId, progress);
    if (!stages?.length) {
      this.set({ progress: next });
      return;
    }
    const nextStages = new Map(this.state.stages);
    nextStages.set(taskId, stages);
    this.set({ progress: next, stages: nextStages });
  }

  /** 某个任务本轮各阶段进度（没有跑过时为空数组）。 */
  stagesOf(taskId: string): RunProgress[] {
    return this.state.stages.get(taskId) ?? [];
  }

  setConnected(connected: boolean): void {
    this.set({ connected });
  }

  /** 追加日志：环形裁剪，避免长时间跑把内存吃光。 */
  appendLogs(entries: LogEntry[]): void {
    if (!entries.length) return;
    const merged = this.state.logs.concat(entries);
    const logs = merged.length > LOG_CAPACITY ? merged.slice(merged.length - LOG_CAPACITY) : merged;
    const counts = { ...this.state.logCounts };
    for (const entry of entries) counts[entry.level] = (counts[entry.level] ?? 0) + 1;
    const lastSeq = Math.max(this.state.lastSeq, entries[entries.length - 1]?.seq ?? 0);
    this.state = { ...this.state, logs, logCounts: counts, lastSeq };
    for (const listener of this.logListeners) listener(entries);
    this.emit();
  }

  resetLogs(): void {
    this.state = { ...this.state, logs: [], logCounts: { debug: 0, info: 0, warn: 0, error: 0 } };
    this.emit();
  }

  setFilter(patch: Partial<LogFilter>): void {
    this.set({ filter: { ...this.state.filter, ...patch } });
  }

  taskConfig(taskId: string): TaskConfig | undefined {
    return this.state.tasks.tasks.find((entry) => entry.config.id === taskId)?.config;
  }

  taskRuntime(taskId: string): TaskRuntime | undefined {
    return this.state.tasks.tasks.find((entry) => entry.config.id === taskId)?.runtime;
  }

  activeTaskId(): string | undefined {
    return this.state.tasks.activeRuns[0]?.taskId;
  }

  isRunning(taskId: string): boolean {
    return this.state.tasks.activeRuns.some((run) => run.taskId === taskId);
  }
}

export const store = new Store();
