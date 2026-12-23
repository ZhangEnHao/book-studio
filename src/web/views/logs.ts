/**
 * 运行日志页：阶段进度条 + 结构化日志控制台。
 *
 * 布局是 `.view-logs`（grid: 自动行 + 1fr 行），控制台自己再拆成
 * 工具栏 / 列表 / 详情三行——所以日志再多也不会把页面撑高，工具栏永远可见。
 */
import type { LogLevel } from '../../shared/contracts.js';
import { api } from '../api.js';
import { el } from '../dom.js';
import { store, type AppState, type LogFilter } from '../store.js';
import { LogConsole } from '../components/logconsole.js';
import { createStageStrip } from '../components/stagestrip.js';
import type { ViewContext, ViewInstance } from '../main.js';

export function mountLogsView(ctx: ViewContext): ViewInstance {
  const root = el('section', { class: 'view view-logs' });
  const summary = el('div', { class: 'card tight' });
  const console = new LogConsole(store.state.filter, {
    onClear: async () => {
      try {
        await api.clearLogs();
        store.resetLogs();
        console.setEntries([]);
        ctx.toast('日志显示已清空（磁盘文件保留）', 'info');
      } catch (error) {
        ctx.toast((error as Error).message, 'error');
      }
    },
    onOpenOutputDir: async () => {
      const dir = store.state.info?.outputDir;
      if (!dir) return;
      try {
        await api.openPath(dir);
      } catch (error) {
        ctx.toast((error as Error).message, 'error');
      }
    },
    onFilterChange: (patch: Partial<LogFilter>) => {
      store.setFilter(patch);
      console.setFilter(store.state.filter);
    },
  });
  console.attachSelection();
  root.append(summary, console.root);

  const unsubscribeLog = store.onLog((entries) => console.append(entries));

  void (async () => {
    try {
      const history = await api.logs({ limit: '3000', minLevel: store.state.filter.minLevel });
      console.setEntries(history.entries);
      if (!store.state.logs.length) store.appendLogs(history.entries);
    } catch (error) {
      ctx.toast(`读取日志失败：${(error as Error).message}`, 'error');
    }
  })();

  let lastSummaryKey = '';
  let lastFilterKey = JSON.stringify(store.state.filter);
  let lastTasksKey = '';

  return {
    root,
    update(state: AppState) {
      console.setEnginePacks(state.info?.packs ?? []);
      // 过滤条件可能被外部（快捷键/持久化设置）改掉，这里以 store 为准同步一次
      const filterKey = JSON.stringify(state.filter);
      if (filterKey !== lastFilterKey) {
        lastFilterKey = filterKey;
        console.setFilter(state.filter);
      }
      const tasksKey = JSON.stringify(state.tasks.tasks.map((entry) => [entry.config.id, entry.config.name, entry.config.target]));
      if (tasksKey !== lastTasksKey) {
        lastTasksKey = tasksKey;
        console.setTasks(state.tasks.tasks.map((entry) => ({
          id: entry.config.id,
          name: entry.config.name ?? '',
          target: entry.config.target ?? '',
        })));
      }
      const activeRuns = state.tasks.activeRuns;
      const runs = activeRuns.map((run) => {
        const entry = state.tasks.tasks.find((item) => item.config.id === run.taskId);
        const progress = state.progress.get(run.taskId) ?? entry?.runtime?.progress;
        const stages = state.stages.get(run.taskId) ?? entry?.runtime?.stages;
        return { run, name: entry?.config.name || entry?.config.target || run.taskId, progress, stages };
      });
      const key = JSON.stringify({
        active: runs.map((item) => [item.run.taskId, item.run.runId, item.progress?.stage, item.progress?.done, item.progress?.total, item.progress?.status, item.progress?.message]),
        counts: state.logCounts,
      });
      if (key === lastSummaryKey) return;
      lastSummaryKey = key;

      const head = el(
        'div',
        { class: 'card-head', style: 'margin-bottom:8px' },
        el('h3', {}, runs.length ? `运行中（${runs.length} 个任务）` : '空闲（没有任务在运行）'),
        el('div', { class: 'spacer' }),
        el('span', { class: 'chip' }, `日志 ${state.logs.length} 行`),
        el('span', { class: 'chip warn' }, `WARN ${state.logCounts.warn ?? 0}`),
        el('span', { class: 'chip error' }, `ERROR ${state.logCounts.error ?? 0}`),
      );
      const blocks = runs.map(({ name, progress, stages }) => {
        const strip = createStageStrip();
        strip.update(stages?.length ? stages : progress ? [progress] : []);
        const percent = progress && progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : 0;
        return el(
          'div',
          { class: 'log-run-block', style: 'margin-top:8px' },
          el(
            'div',
            { class: 'card-head', style: 'margin-bottom:6px' },
            el('h4', {}, `运行中：${name}`),
            progress ? el('span', { class: 'chip accent' }, `${progress.stageTitle} ${percent}%`) : el('span', {}),
          ),
          strip.root,
          el('div', { class: 'small muted', style: 'margin-top:6px' }, progress?.message ?? ''),
          el('div', { class: 'progress', style: 'margin-top:8px' }, el('i', { style: `width:${percent}%` })),
        );
      });
      summary.replaceChildren(head, ...blocks);
    },
    destroy() {
      unsubscribeLog();
    },
  };
}

export type { LogLevel };
