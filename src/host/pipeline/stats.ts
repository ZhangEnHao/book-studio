/**
 * Phase 0 埋点：运行统计。
 *
 * 目的只有一个：让「快了多少」可归因。所以这里只做累加与分位数，
 * 不做任何 I/O、不读环境、不影响流水线行为。
 *
 * 口径固定（改口径前先改这里的测试）：
 * - `byCmd` 只按命令名计数，不含失败与否；
 * - `failed` 单独累加，避免「成功率」被混进分布里；
 * - `p95Ms` 用最近秩：排序后取下标 ceil(0.95n)-1，n=0 时为 0。
 */
import type { EngineCommand } from '../../shared/contracts.js';

export interface EngineCallFact {
  cmd: EngineCommand | string;
  /** 本次调用墙钟耗时（毫秒）。 */
  ms: number;
  ok: boolean;
}

export interface RunStatsSnapshot {
  calls: number;
  failed: number;
  byCmd: Record<string, number>;
  totalMs: number;
  maxMs: number;
  p95Ms: number;
}

export interface RunStats {
  recordCall(fact: EngineCallFact): void;
  snapshot(): RunStatsSnapshot;
}

export function createRunStats(): RunStats {
  const byCmd: Record<string, number> = {};
  const durations: number[] = [];
  let calls = 0;
  let failed = 0;
  let totalMs = 0;
  let maxMs = 0;

  return {
    recordCall(fact) {
      const ms = Number.isFinite(fact.ms) && fact.ms > 0 ? fact.ms : 0;
      calls += 1;
      if (!fact.ok) failed += 1;
      byCmd[fact.cmd] = (byCmd[fact.cmd] ?? 0) + 1;
      durations.push(ms);
      totalMs += ms;
      if (ms > maxMs) maxMs = ms;
    },

    snapshot() {
      const sorted = [...durations].sort((a, b) => a - b);
      const p95 = sorted.length ? sorted[Math.ceil(0.95 * sorted.length) - 1] : 0;
      return {
        calls,
        failed,
        byCmd: { ...byCmd },
        totalMs,
        maxMs,
        p95Ms: p95 ?? 0,
      };
    },
  };
}
