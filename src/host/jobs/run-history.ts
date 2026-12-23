/**
 * 任务「上一次运行」的恢复与旧数据回填。
 *
 * `TaskRuntime` 原先只活在内存里：工作台一重启，跑过很多次、连书都生成过的任务
 * 全都退回「未开始」，与刚新建还没跑过的任务长得一模一样。这里把这些事实
 * （终态、结果摘要、阶段耗时、结束时间）做成可落盘的快照；老版本没有快照时，
 * 从输出目录里的 `builds.json` / `source.json` / 条目缓存反推「它确实跑过」。
 *
 * 注意：这里只读输出目录，绝不改动用户的产物或工作区。
 */
import fs from 'node:fs';
import path from 'node:path';

import type {
  OutputRecord,
  RunMode,
  RunProgress,
  StageId,
  StageStatus,
  TaskConfig,
  TaskRuntime,
  TaskStatus,
} from '../../shared/contracts.js';
import { readJsonSync } from '../util/fsx.js';

const TERMINAL_STATUSES = new Set<TaskStatus>(['success', 'partial', 'failure', 'cancelled', 'interrupted']);
const MODES = new Set<RunMode>(['initial', 'incremental', 'refresh', 'full', 'offline']);

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function normalizeProgress(
  value: unknown,
  taskId: string,
  interrupted: boolean,
): RunProgress | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Partial<RunProgress>;
  if (typeof raw.stage !== 'string') return undefined;
  let status = String(raw.status ?? '') as StageStatus;
  if (interrupted && (status === 'start' || status === 'progress')) status = 'partial';
  // 取消/关闭时阶段注册表会先记一条 failure「已取消」；整体是中断态时改成部分完成，别在界面上标红。
  if (interrupted && status === 'failure' && /已取消/.test(String(raw.message ?? ''))) status = 'partial';
  const progress: RunProgress = {
    runId: String(raw.runId ?? ''),
    taskId,
    stage: raw.stage as StageId,
    stageTitle: String(raw.stageTitle ?? raw.stage),
    status,
    done: finite(raw.done) ?? 0,
    total: finite(raw.total) ?? 0,
    message: String(raw.message ?? ''),
    updatedAt: finite(raw.updatedAt) ?? 0,
  };
  const startedAt = finite(raw.startedAt);
  if (startedAt !== undefined) progress.startedAt = startedAt;
  const elapsedMs = finite(raw.elapsedMs);
  if (elapsedMs !== undefined) progress.elapsedMs = elapsedMs;
  return progress;
}

export interface NormalizeOptions {
  /** 本地工作区里已经缓存的条目数（中断提示里告诉用户「抓到的还在」）。 */
  cachedItems?: number;
}

/**
 * 读盘恢复一个任务的运行快照。
 *
 * 落盘时可能还是 `running`（抓取中进程被杀/断电）：重启后它不可能还在跑，
 * 转成 `interrupted` 并保留缓存说明，而不是永远转圈或假装「未开始」。
 */
export function normalizeStoredRuntime(
  taskId: string,
  raw: unknown,
  options: NormalizeOptions = {},
): TaskRuntime | null {
  if (!raw || typeof raw !== 'object') return null;
  const stored = raw as Partial<TaskRuntime>;
  const storedStatus = String(stored.status ?? '') as TaskStatus;
  const wasRunning = storedStatus === 'running';
  const status = wasRunning ? 'interrupted' : storedStatus;
  if (!TERMINAL_STATUSES.has(status)) return null;

  const runtime: TaskRuntime = { taskId, status };
  if (typeof stored.runId === 'string' && stored.runId) runtime.runId = stored.runId;
  if (typeof stored.mode === 'string' && MODES.has(stored.mode as RunMode)) runtime.mode = stored.mode as RunMode;
  const startedAt = finite(stored.startedAt);
  if (startedAt !== undefined) runtime.startedAt = startedAt;
  const finishedAt = finite(stored.finishedAt);
  if (!wasRunning && finishedAt !== undefined) runtime.finishedAt = finishedAt;

  const cached = options.cachedItems ?? 0;
  let message = typeof stored.message === 'string' ? stored.message : '';
  if (wasRunning) {
    message = cached > 0
      ? `上次运行被中断（已缓存 ${cached} 篇），缓存保留，可继续增量更新`
      : '上次运行被中断（工作台已关闭或异常退出），缓存保留，可继续增量更新';
  } else if (!message && status === 'interrupted') {
    message = cached > 0
      ? `上次运行未完成成书（已缓存 ${cached} 篇），缓存保留，可继续增量更新`
      : '上次运行未完成，缓存保留，可继续增量更新';
  }
  runtime.message = message;

  if (stored.result && typeof stored.result === 'object') {
    runtime.result = stored.result;
  }
  const interrupted = wasRunning || status === 'interrupted';
  const progress = normalizeProgress(stored.progress, taskId, interrupted);
  if (progress) runtime.progress = progress;
  if (Array.isArray(stored.stages)) {
    const stages = stored.stages
      .map((entry) => normalizeProgress(entry, taskId, interrupted))
      .filter((entry): entry is RunProgress => Boolean(entry));
    if (stages.length) runtime.stages = stages;
  }
  return runtime;
}

export interface LegacyHistory {
  /** taskId → 工作区条目数（source.json 记录的上次运行任务）。 */
  workspaces: Map<string, { items: number }>;
  /** taskId → 最近一次成功留下的构建记录。 */
  builds: Map<string, OutputRecord>;
}

/** 只读扫描输出目录，为老版本任务补齐「它跑过」的证据。 */
export function scanLegacyHistory(outputDir: string): LegacyHistory {
  const workspaces = new Map<string, { items: number }>();
  const builds = new Map<string, OutputRecord>();
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(outputDir, { withFileTypes: true });
  } catch {
    return { workspaces, builds };
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const storeDir = path.join(outputDir, entry.name, '_store');
    const source = readJsonSync<{ taskId?: unknown } | null>(path.join(storeDir, 'source.json'), null);
    if (!source || typeof source !== 'object') continue;

    const taskId = typeof source.taskId === 'string' ? source.taskId : '';
    if (taskId) {
      let items = 0;
      try {
        items = fs.readdirSync(path.join(storeDir, 'items')).filter((name) => name.endsWith('.json')).length;
      } catch {
        items = 0;
      }
      const previous = workspaces.get(taskId);
      workspaces.set(taskId, { items: Math.max(previous?.items ?? 0, items) });
    }

    const rows = readJsonSync<OutputRecord[]>(path.join(storeDir, 'builds.json'), []);
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      if (!row || typeof row !== 'object' || typeof row.taskId !== 'string') continue;
      const createdAt = finite(row.createdAt) ?? 0;
      if (!createdAt) continue;
      const previous = builds.get(row.taskId);
      if (!previous || (finite(previous.createdAt) ?? 0) < createdAt) builds.set(row.taskId, row);
    }
  }
  return { workspaces, builds };
}

function interruptedMessage(items: number, built: boolean): string {
  if (items > 0) {
    return built
      ? `上次运行未完成成书（已缓存 ${items} 篇），缓存保留，可继续增量更新`
      : `上次运行未完成成书（已缓存 ${items} 篇），缓存保留，可继续更新`;
  }
  return '上次运行未完成（未留下本地缓存），可重新开始';
}

/**
 * 老版本没有运行快照时，从工作区反推「上次跑到了哪」。
 *
 * 取值刻意保守：有构建记录才算「已完成」；只有工作区缓存没有成书记录算「未完成」；
 * 连工作区都没有但 `lastRunAt` 有值，说明上次启动过却连文件夹都没建出来，也算未完成。
 */
export function inferLegacyRuntime(task: TaskConfig, history: LegacyHistory): TaskRuntime | null {
  const lastRunAt = finite(task.lastRunAt);
  const startedAt = lastRunAt && lastRunAt > 0 ? lastRunAt : undefined;
  const build = history.builds.get(task.id);
  const workspace = history.workspaces.get(task.id);

  if (build) {
    const finishedAt = finite(build.createdAt) ?? 0;
    if (startedAt && finishedAt && startedAt > finishedAt + 1000) {
      // 最近一次启动发生在最后一次成书之后：那之后还有一次没跑完的尝试。
      return {
        taskId: task.id,
        status: 'interrupted',
        startedAt,
        message: interruptedMessage(workspace?.items ?? 0, true),
      };
    }
    const status: TaskStatus =
      build.status === 'partial' ? 'partial'
        : build.status === 'failure' ? 'failure'
          : build.status === 'cancelled' ? 'cancelled'
            : build.status === 'interrupted' ? 'interrupted'
              : 'success';
    const count = finite(build.itemCount) ?? 0;
    const volumes = finite(build.volumes) ?? 0;
    const message = status === 'success' || status === 'partial'
      ? `完成：${count} 篇 / ${volumes} 卷`
      : String(build.message || (status === 'failure' ? '上次运行失败' : '上次运行未完成'));
    const runtime: TaskRuntime = { taskId: task.id, status, message };
    // 启动时间只在它确实早于结束、且相差不超过一周时采用，避免把更早的重跑算进本轮耗时。
    if (startedAt && finishedAt && startedAt <= finishedAt && finishedAt - startedAt <= 7 * 24 * 3600 * 1000) {
      runtime.startedAt = startedAt;
    }
    if (finishedAt) runtime.finishedAt = finishedAt;
    return runtime;
  }

  if (workspace) {
    return {
      taskId: task.id,
      status: 'interrupted',
      startedAt,
      message: interruptedMessage(workspace.items, false),
    };
  }
  if (startedAt) {
    return {
      taskId: task.id,
      status: 'interrupted',
      startedAt,
      message: '上次运行未完成（未留下本地缓存），可重新开始',
    };
  }
  return null;
}
