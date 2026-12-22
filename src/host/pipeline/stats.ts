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
 * - `recordRequestStats` 是 S3 通道（包内每条 HTTP 请求的事实）：
 *   状态码不可用的记录整条跳过；其余数值非法时按 0 计，绝不抛错——
 *   观测代码不允许把用户的任务搞崩。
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
  /** S3：包内 HTTP 请求条数。旧包不上报时保持 0。 */
  requests: number;
  /** S3：包内请求耗时合计（不含睡眠）。 */
  requestMs: number;
  /** S3：包内主动睡眠合计——这是「时间归因预算」里最关键的一项。 */
  sleepMs: number;
  /** S3：响应体字节合计。 */
  bytes: number;
  /** S3：按 HTTP 状态码分组的请求数。 */
  byStatus: Record<string, number>;
  /** S3：按归因类别（list/detail/image/gap/other…）分组的请求与等待。 */
  byKind: Record<string, KindStats>;
}

/** 一类请求的累计事实：请求数/耗时/睡眠/字节。`gap` 只有 sleepMs。 */
export interface KindStats {
  requests: number;
  requestMs: number;
  sleepMs: number;
  bytes: number;
}

/** 包内一条 HTTP 请求的事实（何字段都可能缺：旧包、新字段、部分失败）。 */
export interface RequestStatsFact {
  ms?: number;
  sleepMs?: number;
  status?: number | string;
  bytes?: number;
  /** 可选归因标签：list / detail / image / gap …；缺失按 other 计。 */
  kind?: string;
}

export interface RunStats {
  recordCall(fact: EngineCallFact): void;
  recordRequestStats(fact?: RequestStatsFact | null): void;
  snapshot(): RunStatsSnapshot;
}

export function createRunStats(): RunStats {
  const byCmd: Record<string, number> = {};
  const durations: number[] = [];
  let calls = 0;
  let failed = 0;
  let totalMs = 0;
  let maxMs = 0;

  let requests = 0;
  let requestMs = 0;
  let sleepMs = 0;
  let bytes = 0;
  const byStatus: Record<string, number> = {};
  const byKind: Record<string, KindStats> = {};

  /** 非有限或负值一律按 0——观测数据的坏值不该变成任务失败。 */
  const sanitize = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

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

    recordRequestStats(fact) {
      if (!fact || typeof fact !== 'object') return;
      const status = Number(fact.status);
      // 没有可用状态码的记录无法归因，整条跳过（旧包、半截上报都走这里）
      if (!Number.isFinite(status)) return;
      const kind = typeof fact.kind === 'string' && fact.kind.trim() ? fact.kind.trim() : 'other';
      const ms = sanitize(fact.ms);
      const slept = sanitize(fact.sleepMs);
      const size = sanitize(fact.bytes);
      const bucket = byKind[kind] ?? (byKind[kind] = { requests: 0, requestMs: 0, sleepMs: 0, bytes: 0 });
      sleepMs += slept;
      bucket.sleepMs += slept;
      // 翻页等待不是 HTTP 请求：只记等待，不计入请求数/状态码（否则「请求 N 条」会虚高）
      if (kind === 'gap') return;
      requests += 1;
      requestMs += ms;
      bytes += size;
      bucket.requests += 1;
      bucket.requestMs += ms;
      bucket.bytes += size;
      const key = String(status);
      byStatus[key] = (byStatus[key] ?? 0) + 1;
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
        requests,
        requestMs,
        sleepMs,
        bytes,
        byStatus: { ...byStatus },
        byKind: Object.fromEntries(Object.entries(byKind).map(([kind, value]) => [kind, { ...value }])),
      };
    },
  };
}
