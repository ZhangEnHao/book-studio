/**
 * 阶段条（任务行与日志页共用）。
 *
 * 之前每条阶段标签只有名字，**用时只存在于「当前阶段」的那条 message 里**：
 * 阶段一结束就被下一个阶段覆盖，跑完之后界面上只剩最后一个「收尾 0s」。
 * 这里把每个阶段的耗时直接钉在标签上：结束的显示实际耗时，跑动中的显示实时耗时。
 */
import {
  STAGE_ORDER,
  STAGE_TITLE,
  type RunProgress,
  type StageId,
  type StageStatus,
} from '../../shared/contracts.js';
import { el, fmtDuration } from '../dom.js';

const STATUS_TEXT: Record<string, string> = {
  waiting: '未开始',
  start: '运行中',
  progress: '运行中',
  success: '完成',
  partial: '部分完成',
  failure: '失败',
  skip: '跳过',
};

export interface StageStripView {
  root: HTMLElement;
  /** 用某个任务本轮的阶段进度刷新标签（按 stage 归并，缺的阶段显示「未开始」）。 */
  update(stages: RunProgress[] | undefined, now?: number): void;
}

export function createStageStrip(order: readonly StageId[] = STAGE_ORDER): StageStripView {
  const root = el('div', { class: 'stage-strip' });
  const chips = new Map<StageId, { root: HTMLElement; time: HTMLElement }>();

  for (const id of order) {
    const label = STAGE_TITLE[id] ?? id;
    const time = el('span', { class: 'stage-time' });
    const chip = el('span', { class: 'stage-chip' }, el('span', { class: 'stage-name' }, label), time);
    chips.set(id, { root: chip, time });
    root.append(chip);
  }

  function update(stages: RunProgress[] | undefined, now = Date.now()): void {
    const byStage = new Map<StageId, RunProgress>();
    for (const entry of stages ?? []) byStage.set(entry.stage, entry);

    for (const [id, chip] of chips) {
      const entry = byStage.get(id);
      const status = entry?.status ?? 'waiting';
      const duration = stageDuration(entry, now);
      chip.root.className = `stage-chip ${stageClass(status)}`.trim();
      chip.time.textContent = duration;
      chip.time.style.display = duration ? '' : 'none';
      const label = STAGE_TITLE[id] ?? id;
      chip.root.setAttribute(
        'title',
        `${label}：${STATUS_TEXT[status] ?? status}${duration ? `（${duration}）` : ''}`,
      );
    }
  }

  update([]);
  return { root, update };
}

/** 阶段标签上显示的用时：跑动中按起点算实时值，结束后用服务端钉住的真实耗时。 */
function stageDuration(entry: RunProgress | undefined, now: number): string {
  if (!entry) return '';
  if (entry.status === 'skip') return '跳过';
  if (entry.status === 'start' || entry.status === 'progress') {
    return entry.startedAt ? fmtDuration(Math.max(0, now - entry.startedAt)) : '';
  }
  if (entry.elapsedMs === undefined) return '';
  return fmtDuration(entry.elapsedMs);
}

function stageClass(status: StageStatus | string): string {
  if (status === 'start' || status === 'progress') return 'running';
  if (status === 'success') return 'success';
  if (status === 'partial') return 'partial';
  if (status === 'failure') return 'failure';
  if (status === 'skip') return 'skip';
  return '';
}
