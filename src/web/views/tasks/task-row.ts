/**
 * 任务列表：**键控渲染**（按 task.id 复用 DOM）。
 *
 * 为什么不用「每次状态变化就整块 replaceChildren」：
 * 运行中的任务每秒会推好几次进度事件，整块重建会让按钮闪、滚动位置跳、点击落空。
 * 这里改成：第一次建行，之后只 patch 变化的文本/类名/进度条宽度。
 *
 * 行里展示的耗时（踩过的坑）：
 * - 每个阶段的用时钉在阶段标签上（`components/stagestrip.ts`），不是只写在 message 里——
 *   只写在 message 里的话，下一个阶段一开始就被覆盖，跑完只剩「收尾 0s」；
 * - 收尾这种几十毫秒的阶段显示成毫秒，不再四舍五入成「0s」；
 * - 跑完之后 message 换成运行摘要（完成：xx 篇 / xx 卷），不再显示某一个阶段的耗时。
 */
import type { RunProgress, TaskConfig, TaskRuntime } from '../../../shared/contracts.js';
import { contentTypeLabel, normalizeBookName } from '../../../shared/naming.js';
import { el, fmtDuration } from '../../dom.js';
import { createStageStrip } from '../../components/stagestrip.js';
import { formatWhen, primaryAction, runModePrefix } from '../../task-presentation.js';

export interface TaskRowModel {
  config: TaskConfig;
  runtime?: TaskRuntime;
  progress?: RunProgress;
  /** 本轮全部阶段的进度（含耗时）；没有就跑动中的那一条。 */
  stages?: RunProgress[];
  running: boolean;
  /** 当前正在编辑的任务（右侧抽屉里那一个）。 */
  editing?: boolean;
}

export function statusLabel(status: string): string {
  return (
    {
      idle: '未开始',
      running: '运行中',
      success: '已完成',
      partial: '部分完成',
      failure: '失败',
      cancelled: '已取消',
      interrupted: '已中断',
    } as Record<string, string>
  )[status] ?? status;
}

export function statusClass(status: string): string {
  if (status === 'running') return 'accent';
  if (status === 'success') return 'ok';
  if (status === 'partial') return 'warn';
  if (status === 'failure') return 'error';
  if (status === 'cancelled' || status === 'interrupted') return 'warn';
  return '';
}

/** 单行的 DOM 与 patch 能力（行内节点引用一次拿好，之后不再查询）。 */
export interface TaskRowView {
  readonly id: string;
  root: HTMLElement;
  patch(model: TaskRowModel): void;
  /** 只刷新随进度变化的部分（耗时/进度条/阶段标签），不碰结构。 */
  patchProgress(model: TaskRowModel): void;
}

export interface TaskRowHandlers {
  onEdit(task: TaskConfig): void;
  onRecognize(task: TaskConfig): void;
  onPreview(task: TaskConfig): void;
  onRun(task: TaskConfig): void;
  onCancel(task: TaskConfig): void;
  onRebuild(task: TaskConfig): void;
  /** 打开这个任务的产物目录（还没生成过由服务端给出提示）。 */
  onOpenDir(task: TaskConfig): void;
  onRemove(task: TaskConfig): void;
}

export function createTaskRow(model: TaskRowModel, handlers: TaskRowHandlers): TaskRowView {
  const { config, id } = { config: model.config, id: model.config.id };

  const titleText = el('span', { class: 'task-title-text' });
  const statusChip = el('span', { class: 'chip' });
  const durationChip = el('span', { class: 'chip' });
  const kindChip = el('span', { class: 'chip' }, contentTypeLabel(config.kinds));
  const commentChip = el('span', { class: 'chip accent' }, '含评论');
  const flatChip = el('span', { class: 'chip' }, '平铺');
  const offlineChip = el('span', { class: 'chip warn' }, '离线');
  const targetText = el('span', { class: 'task-info-text task-info-target' });
  const messageText = el('span', { class: 'task-info-text task-info-message' });
  // 目标链接、实时进度 / 完成摘要、总用时共用同一行：运行态多出来的文字不能把卡片撑高。
  const targetLine = el('div', { class: 'sub task-info' }, targetText, messageText, durationChip);
  const bar = el('i', { 'data-bar': id, style: 'width:0%' });
  const barWrap = el('div', { class: 'progress' }, bar);
  const stageStrip = createStageStrip();

  const button = (label: string, variant: string, handler: () => void): HTMLButtonElement => {
    const node = el('button', { class: `btn sm ${variant}`.trim(), type: 'button' });
    node.textContent = label;
    node.addEventListener('click', (event) => {
      event.preventDefault();
      handler();
    });
    return node;
  };

  const initialAction = primaryAction(config, model.runtime);
  const runButton = button(initialAction.label, 'primary', () => handlers.onRun(config));
  runButton.title = initialAction.hint;
  const cancelButton = button('取消', 'danger', () => handlers.onCancel(config));

  const actions = el(
    'div',
    { class: 'actions' },
    button('编辑', '', () => handlers.onEdit(config)),
    button('识别链接', '', () => handlers.onRecognize(config)),
    button('预览清单', '', () => handlers.onPreview(config)),
    model.running ? cancelButton : runButton,
    button('重新排版', '', () => handlers.onRebuild(config)),
    button('打开目录', '', () => handlers.onOpenDir(config)),
    button('删除', 'danger', () => handlers.onRemove(config)),
  );

  const root = el(
    'div',
    { class: 'task-row', 'data-task': id },
    el(
      'div',
      { class: 'task-main' },
      el('div', { class: 'title' }, titleText, statusChip, kindChip, commentChip, flatChip, offlineChip),
      targetLine,
      barWrap,
    ),
    actions,
    // 阶段条占满整张卡片宽度（跨两列），14 个节点在一行放得下就不该被按钮列挤成两行
    stageStrip.root,
  );

  // 只有「开始」和「取消」两个按钮会随运行状态互换，其余按钮保持引用不变（避免闪烁与误点）
  let currentRunButton: HTMLElement = model.running ? cancelButton : runButton;

  function patch(next: TaskRowModel): void {
    titleText.textContent = normalizeBookName(next.config.name) || `未命名（${contentTypeLabel(next.config.kinds)}）`;
    kindChip.textContent = contentTypeLabel(next.config.kinds);
    commentChip.style.display = next.config.withComments ? '' : 'none';
    flatChip.style.display = next.config.flat ? '' : 'none';
    offlineChip.style.display = next.config.offline ? '' : 'none';
    root.classList.toggle('selected', Boolean(next.editing));
    const action = primaryAction(next.config, next.runtime);
    runButton.textContent = action.label;
    runButton.title = action.hint;
    patchLive(next);
  }

  /** 随进度变化的那些部分：状态、耗时、进度条、阶段标签。每次状态推送都会走到这里。 */
  function patchLive(next: TaskRowModel): void {
    const status = next.running ? 'running' : (next.runtime?.status ?? 'idle');
    statusChip.className = `chip ${statusClass(status)}`.trim();
    statusChip.textContent = statusLabel(status);

    durationChip.textContent = totalDurationText(next);
    durationChip.style.display = durationChip.textContent ? '' : 'none';

    const message = rowMessage(next);
    const target = next.config.target || '（还没填链接）';
    targetText.textContent = target;
    messageText.textContent = message;
    messageText.style.display = message ? '' : 'none';
    targetLine.classList.toggle('has-message', Boolean(message));
    targetLine.title = message ? `${message} · ${target}` : target;

    // 进度条只属于「正在跑的那一个」：其余行连灰色轨道都不留，
    // 否则一个任务开跑时整页都像在跑（用户只能靠蓝色填充分辨谁真有进度）
    barWrap.style.display = next.running ? '' : 'none';
    const percent = next.running && next.progress && next.progress.total > 0
      ? Math.min(100, Math.round((next.progress.done / next.progress.total) * 100))
      : 0;
    bar.style.width = `${percent}%`;

    // 阶段条只在「正在跑」或「有阶段快照」时出现：
    // 从没跑过的任务和只有结果没有阶段明细的老任务不占一排「未开始」灰标签。
    const stages = stagesFor(next);
    const showStages = next.running || stages.length > 0;
    stageStrip.root.style.display = showStages ? '' : 'none';
    if (showStages) stageStrip.update(stages);

    const wanted = next.running ? cancelButton : runButton;
    if (wanted !== currentRunButton) {
      // 兼容最小 DOM 桩（它没有 replaceWith）：有就用，没有就退回父子替换
      const parent = currentRunButton.parentElement;
      if (typeof currentRunButton.replaceWith === 'function') {
        currentRunButton.replaceWith(wanted);
      } else if (parent) {
        parent.replaceChild(wanted, currentRunButton);
      }
      currentRunButton = wanted;
    }
  }

  patch(model);
  return { id, root, patch, patchProgress: patchLive };
}

/** 本轮各阶段的进度：优先用完整列表，只有当前阶段时退化成一条。 */
function stagesFor(model: TaskRowModel): RunProgress[] {
  if (model.stages?.length) return model.stages;
  return model.progress ? [model.progress] : [];
}

/**
 * 一行文字说明。
 *
 * 跑动中显示「阶段：细节」；跑完显示运行摘要（`runtime.message`）——
 * 结束之后还挂着最后一个阶段的「耗时 3ms」既没用，也正是用户看到的「收尾 0 秒」。
 */
function rowMessage(model: TaskRowModel): string {
  if (model.running) {
    const message = model.progress?.message ?? model.runtime?.message ?? '';
    const stageTitle = model.progress?.stageTitle ?? '';
    const body = message ? (stageTitle ? `${stageTitle}：${message}` : message) : stageTitle;
    const prefix = runModePrefix(model.runtime?.mode);
    return [prefix, body].filter(Boolean).join(' · ');
  }
  const status = model.runtime?.status ?? 'idle';
  if (status === 'success' || status === 'partial' || status === 'failure' || status === 'cancelled' || status === 'interrupted') {
    const raw = (model.runtime?.message ?? '').trim();
    let text = raw;
    if (status === 'success') text = raw || '已完成';
    else if (status === 'partial') text = raw ? raw.replace(/^完成：/, '部分完成：') : '部分完成';
    else if (status === 'failure') text = raw ? (/^失败/.test(raw) ? raw : `失败：${raw}`) : '运行失败';
    else if (status === 'cancelled') text = raw || '已取消，已抓到的缓存保留';
    else if (status === 'interrupted') text = raw || '上次运行未完成，缓存保留';
    const when = formatWhen(model.runtime?.finishedAt);
    return when ? `${text} · ${when}` : text;
  }
  return model.progress?.message ?? model.runtime?.message ?? '';
}

/** 总用时：跑完用服务端记的时长，跑动中按开始时间实时算。 */
function totalDurationText(model: TaskRowModel): string {
  const runtime = model.runtime;
  const total = runtime?.result?.durationMs
    ?? (runtime?.startedAt && runtime?.finishedAt ? runtime.finishedAt - runtime.startedAt : 0);
  if (total > 0) return `总用时 ${fmtDuration(total)}`;
  if (model.running && runtime?.startedAt) return `已运行 ${fmtDuration(Date.now() - runtime.startedAt)}`;
  return '';
}
