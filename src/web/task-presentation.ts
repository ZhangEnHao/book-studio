/**
 * 任务相关的展示文案（纯函数，宿主快照 → 人话）。
 *
 * 这里只回答三个用户会问的问题：
 * 1. 这任务之前跑过吗？上次结果是什么？（重启后不能全变成「未开始」）
 * 2. 再点一次是重头抓还是增量更新？（按钮直接说清楚）
 * 3. 现在在跑哪个书、到哪一步了？（顶栏与卡片头不再展示裸链接和干巴巴的数量）
 */
import type { RunMode, RunProgress, TaskConfig, TaskRuntime } from '../shared/contracts.js';
import { defaultBookTitle, normalizeBookName } from '../shared/naming.js';

export interface TaskEntryLike {
  config: TaskConfig;
  runtime?: TaskRuntime;
}

export interface ActiveRunRefLike {
  taskId: string;
  runId: string;
}

/** 界面上书名/任务的统一称呼：书名 → 昵称生成的默认书名 → 目标 token。 */
export function taskDisplayName(config: TaskConfig | undefined): string {
  if (!config) return '未命名任务';
  const book = normalizeBookName(config.name);
  if (book) return book;
  const author = (config.authorName ?? '').trim();
  if (author) return defaultBookTitle(author, config.kinds, config.source);
  const target = (config.target ?? '').trim();
  if (!target) return '未命名任务';
  const token = target
    .replace(/^https?:\/\/(?:www\.)?zhihu\.com\/people\//i, '')
    .replace(/[/?#].*$/, '')
    .trim();
  return token ? `知乎作者 ${token}` : '未命名任务';
}

/** 结束时间用「今天 / 昨天 / 几月几日」说人话，重启后一眼知道是哪次跑的。 */
export function formatWhen(ms: number | undefined | null, now = Date.now()): string {
  if (!ms || !Number.isFinite(ms)) return '';
  const date = new Date(ms);
  const current = new Date(now);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (value: number): string => (value < 10 ? `0${value}` : String(value));
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const sameDay = (left: Date, right: Date): boolean =>
    left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate();
  if (sameDay(date, current)) return `今天 ${hm}`;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (sameDay(date, yesterday)) return `昨天 ${hm}`;
  if (date.getFullYear() === current.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${hm}`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${hm}`;
}

export function progressPercent(progress: RunProgress | undefined | null): number {
  if (!progress || !progress.total || progress.total <= 0) return 0;
  const value = Math.round((progress.done / progress.total) * 100);
  return Math.max(0, Math.min(100, value));
}

function runModeVerb(mode: RunMode | undefined): string {
  switch (mode) {
    case 'incremental': return '正在增量更新';
    case 'full': return '正在全量重抓';
    case 'refresh': return '正在重新抓取';
    case 'offline': return '正在重新排版';
    case 'initial': return '正在生成';
    default: return '正在运行';
  }
}

/** 运行中信息行的前缀（首次运行不加前缀，保持「阶段：细节」）。 */
export function runModePrefix(mode: RunMode | undefined): string {
  switch (mode) {
    case 'incremental': return '增量更新';
    case 'full': return '全量重抓';
    case 'refresh': return '重新抓取';
    case 'offline': return '离线重排';
    default: return '';
  }
}

export interface ActiveRunsInput {
  tasks: TaskEntryLike[];
  activeRuns: ActiveRunRefLike[];
  progress: ReadonlyMap<string, RunProgress>;
}

export interface ActiveRunCopy {
  /** 顶栏胶囊上的一行字。 */
  text: string;
  /** 悬停看详情（包含阶段说明/当前消息）。 */
  detail: string;
  count: number;
}

/**
 * 顶栏运行提示：用书名代替裸链接，并带当前阶段与百分比。
 * 没任务在跑时返回 null（界面隐藏整个胶囊，不留「运行中：」空壳）。
 */
export function describeActiveRuns(source: ActiveRunsInput): ActiveRunCopy | null {
  const count = source.activeRuns.length;
  if (!count) return null;
  const runs = source.activeRuns.map((run) => {
    const entry = source.tasks.find((task) => task.config.id === run.taskId);
    const runtime = entry?.runtime;
    const name = taskDisplayName(entry?.config);
    const progress = source.progress.get(run.taskId) ?? runtime?.progress;
    const percent = progressPercent(progress);
    const phase = [progress?.stageTitle?.trim() ?? '', percent ? `${percent}%` : ''].filter(Boolean).join(' ');
    const verb = runModeVerb(runtime?.mode);
    const text = `${verb}《${name}》${phase ? ` · ${phase}` : ''}`;
    const detail = [`${name}：${verb}`, phase, progress?.message?.trim() ?? ''].filter(Boolean).join(' · ');
    return { name, text, detail };
  });
  if (runs.length === 1) {
    const only = runs[0]!;
    return { text: only.text, detail: `${only.detail}\n点击查看任务`, count };
  }
  return {
    text: `正在运行 ${count} 个任务：${runs.map((run) => run.name).join('、')}`,
    detail: `${runs.map((run) => run.detail).join('\n')}\n点击查看任务`,
    count,
  };
}

export type SummaryTone = '' | 'ok' | 'warn' | 'error' | 'accent';

export interface TaskSummaryChip {
  key: 'running' | 'success' | 'partial' | 'failure' | 'unfinished' | 'idle';
  label: string;
  count: number;
  tone: SummaryTone;
  pulse?: boolean;
}

/** 卡片头的一眼总览：运行中 / 已完成 / 部分完成 / 失败 / 未完成 / 未开始。 */
export function summarizeTaskStates(
  tasks: TaskEntryLike[],
  activeRuns: ActiveRunRefLike[],
): TaskSummaryChip[] {
  const counts = { running: 0, success: 0, partial: 0, failure: 0, unfinished: 0, idle: 0 };
  const activeIds = new Set(activeRuns.map((run) => run.taskId));
  const known = new Set<string>();
  for (const entry of tasks) {
    known.add(entry.config.id);
    if (activeIds.has(entry.config.id)) {
      counts.running += 1;
      continue;
    }
    switch (entry.runtime?.status) {
      case 'running': counts.running += 1; break;
      case 'success': counts.success += 1; break;
      case 'partial': counts.partial += 1; break;
      case 'failure': counts.failure += 1; break;
      case 'cancelled':
      case 'interrupted': counts.unfinished += 1; break;
      default: counts.idle += 1;
    }
  }
  for (const taskId of activeIds) {
    if (!known.has(taskId)) counts.running += 1;
  }
  const chips: TaskSummaryChip[] = [];
  if (counts.running) chips.push({ key: 'running', label: '运行中', count: counts.running, tone: 'accent', pulse: true });
  if (counts.success) chips.push({ key: 'success', label: '已完成', count: counts.success, tone: 'ok' });
  if (counts.partial) chips.push({ key: 'partial', label: '部分完成', count: counts.partial, tone: 'warn' });
  if (counts.failure) chips.push({ key: 'failure', label: '失败', count: counts.failure, tone: 'error' });
  if (counts.unfinished) chips.push({ key: 'unfinished', label: '未完成', count: counts.unfinished, tone: 'warn' });
  if (counts.idle) chips.push({ key: 'idle', label: '未开始', count: counts.idle, tone: '' });
  return chips;
}

export function hasRunHistory(config: TaskConfig, runtime?: TaskRuntime): boolean {
  return Boolean(runtime && runtime.status !== 'idle') || Boolean(config.lastRunAt);
}

export interface PrimaryActionCopy {
  label: string;
  hint: string;
}

/**
 * 主按钮文案：没跑过的叫「开始」，跑过的默认是「增量更新」。
 *
 * 如果任务在编辑里改成了全量/强制重抓，按钮也跟着变，不拿「增量更新」骗人。
 */
export function primaryAction(config: TaskConfig, runtime?: TaskRuntime): PrimaryActionCopy {
  if (!hasRunHistory(config, runtime)) {
    return { label: '开始', hint: '从第一页开始，生成这本书' };
  }
  if (config.offline) {
    return { label: '重新排版', hint: '不联网，用本地已有缓存重新排版成书' };
  }
  if (config.force) {
    return { label: '重新抓取', hint: '忽略缓存，重新抓取正文与评论' };
  }
  if (config.full || !config.incremental) {
    return { label: '全量重抓', hint: '不沿用增量断点，从头翻清单并重新抓取' };
  }
  return { label: '增量更新', hint: '只补新发布的内容，已有缓存继续用' };
}
