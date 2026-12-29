/**
 * 全局节奏协调器：多个引擎进程共用一份请求授权、累积疲劳与压力冷却。
 *
 * 为什么必须有：档 2 每个联网任务各自一套本地节奏，N 个任务同时跑就把对知乎的
 * 请求率放大 N 倍，且各进程会「一起醒来」形成突发。这里集中发令牌（下一次最早
 * 允许发出的绝对时刻），任一进程遇到风控时全员立即退让并进入冷却。
 *
 * 节奏策略（与两个引擎包里的 pacer.py 保持逐项一致，详见 docs/pacing-policy.md）：
 * - 起始间隔 = 用户设置的 requestDelay（默认 2s），连续成功按 tightenRatio 缓慢收紧；
 * - 下限随本会话累计请求数按 log2 渐进抬高（累积疲劳）：跑得越久越慢，
 *   不采用「前 N 篇慢、后面再加速」——风控是按会话累计窗口触发的；
 * - 403/429/5xx/567 或静默风控（200 空正文/验证页）立即 ×2.5 退让，
 *   进入至少 20 次请求的冷却期（期间禁止加速），连续风控指数退避到上限 30s。
 *
 * 协议：本机 TCP，一行一个 JSON（与引擎包握手风格一致，绕开管道 stdio 限制）。
 * 请求 {"token":"...","cmd":"acquire|report|release","runId":"..."[,"risk":true]}
 * 应答 {"ok":true,"waitMs":0,"intervalMs":2000,"cooldown":false} / {"ok":false,"error":"..."}
 */
import net from 'node:net';

export interface CoordinatorReply {
  ok: boolean;
  waitMs?: number;
  intervalMs?: number;
  /** 当前是否处在风控冷却期（包侧可据此提示用户已降速）。 */
  cooldown?: boolean;
  error?: string;
}

export interface CoordinatorOptions {
  initialMs?: number;
  minMs?: number;
  maxMs?: number;
  tightenRatio?: number;
  relaxRatio?: number;
  slowMs?: number;
  /** 风控/403/429/5xx 时的立即退让倍数（比慢响应更狠）。 */
  throttleRatio?: number;
  /** 一次风控后禁止加速的请求数；连续风控会延长，上限 60。 */
  cooldownRequests?: number;
}

interface CoordinatorRequest {
  token?: string;
  cmd?: string;
  runId?: string;
  status?: number;
  elapsedMs?: number;
  /** 静默风控（200 空正文 / 验证页 / 雪球 567）也按压力处理。 */
  risk?: boolean;
}

export class RequestCoordinator {
  /** 策略常数；与引擎包 pacer.py 的 FATIGUE_* / THROTTLE_RATIO 同步。 */
  static readonly FATIGUE_RATIO = 0.7;
  static readonly FATIGUE_SLOPE = 0.25;
  static readonly FATIGUE_WINDOW = 100;
  static readonly THROTTLE_RATIO = 2.5;
  static readonly COOLDOWN_REQUESTS = 20;
  static readonly COOLDOWN_EXTEND = 10;
  static readonly COOLDOWN_MAX = 60;

  private server: net.Server | null = null;
  private port = 0;
  private readonly token = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  private readonly minMs: number;
  private readonly maxMs: number;
  private readonly baseMs: number;
  private readonly tightenRatio: number;
  private readonly relaxRatio: number;
  private readonly throttleRatio: number;
  private readonly cooldownRequests: number;
  private readonly slowMs: number;
  private intervalMs: number;
  private nextAllowedAt = 0;
  /** 本会话累计发出的请求授权数（跨引擎进程共享）：用于累积疲劳曲线。 */
  private requestCount = 0;
  /** 冷却期结束时的累计请求数；期间收紧被下限锁住。 */
  private cooldownUntil = 0;
  private cooldownFloorMs = 0;
  /** 冷却期内的连续压力次数：连续遇压时指数退避。 */
  private pressureStreak = 0;
  /** 最近一次预约的 runId 与对应时刻，用于取消时回收尚未使用的空档。 */
  private lastReservation: { runId: string; slot: number } | null = null;

  constructor(options: CoordinatorOptions = {}) {
    this.minMs = Math.max(1, Math.trunc(options.minMs ?? 400));
    this.maxMs = Math.max(this.minMs, Math.trunc(options.maxMs ?? 30000));
    this.tightenRatio = options.tightenRatio ?? 0.92;
    this.relaxRatio = Math.max(
      1 / Math.max(1e-6, this.tightenRatio) * 1.5,
      options.relaxRatio ?? 2.0,
    );
    this.throttleRatio = options.throttleRatio ?? RequestCoordinator.THROTTLE_RATIO;
    this.cooldownRequests = Math.max(1, Math.trunc(options.cooldownRequests ?? RequestCoordinator.COOLDOWN_REQUESTS));
    this.slowMs = options.slowMs ?? 1500;
    this.baseMs = this.clamp(options.initialMs ?? 2000);
    this.intervalMs = this.baseMs;
  }

  get running(): boolean {
    return this.server !== null;
  }

  get boundPort(): number {
    return this.port;
  }

  get authToken(): string {
    return this.token;
  }

  /** 传给引擎进程的环境变量：没有这些变量时包内退回本地节奏。 */
  env(): Record<string, string> {
    return {
      ZHIHU_STUDIO_COORDINATOR_HOST: '127.0.0.1',
      ZHIHU_STUDIO_COORDINATOR_PORT: String(this.port),
      ZHIHU_STUDIO_COORDINATOR_TOKEN: this.token,
    };
  }

  async start(): Promise<{ port: number; token: string }> {
    if (this.server) return { port: this.port, token: this.token };
    const server = net.createServer((socket) => this.handle(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    this.server = server;
    const address = server.address();
    this.port = typeof address === 'object' && address ? address.port : 0;
    return { port: this.port, token: this.token };
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** 通知协调器释放这个运行尚未使用的预约（任务取消/结束时调用）。 */
  async releaseRun(runId: string): Promise<void> {
    if (!this.server) return;
    const request = { token: this.token, cmd: 'release', runId };
    await new Promise<void>((resolve) => {
      const socket = net.connect({ port: this.port, host: '127.0.0.1' });
      socket.setTimeout(1500, () => {
        socket.destroy();
        resolve();
      });
      socket.on('connect', () => socket.write(`${JSON.stringify(request)}\n`));
      socket.on('data', () => {
        socket.destroy();
        resolve();
      });
      socket.on('error', () => resolve());
    });
  }

  private clamp(value: number): number {
    return Math.trunc(Math.max(this.minMs, Math.min(this.maxMs, value)));
  }

  private handle(socket: net.Socket): void {
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const index = buffer.indexOf('\n');
      if (index === -1) return;
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      let reply: CoordinatorReply;
      try {
        reply = this.dispatch(JSON.parse(line) as CoordinatorRequest);
      } catch {
        reply = { ok: false, error: 'BAD_REQUEST' };
      }
      socket.end(`${JSON.stringify(reply)}\n`);
    });
    socket.on('error', () => undefined);
  }

  private dispatch(request: CoordinatorRequest): CoordinatorReply {
    if (request.token !== this.token) return { ok: false, error: 'FORBIDDEN' };
    const runId = String(request.runId ?? '');
    if (!runId) return { ok: false, error: 'BAD_RUN_ID' };
    if (request.cmd === 'acquire') return this.acquire(runId);
    if (request.cmd === 'report') return this.report(request);
    if (request.cmd === 'release') return this.release(runId);
    return { ok: false, error: 'UNKNOWN_COMMAND' };
  }

  private inCooldown(): boolean {
    return this.cooldownUntil > 0 && this.requestCount < this.cooldownUntil;
  }

  /** 累积疲劳下限：跑得越久，允许的最快节奏越保守（1+0.25*log2(1+n/100)）。 */
  private fatigueFloor(): number {
    const factor = 1 + RequestCoordinator.FATIGUE_SLOPE
      * Math.log2(1 + this.requestCount / RequestCoordinator.FATIGUE_WINDOW);
    return this.clamp(Math.trunc(this.baseMs * RequestCoordinator.FATIGUE_RATIO * factor));
  }

  private effectiveFloor(): number {
    return this.inCooldown() ? Math.max(this.fatigueFloor(), this.cooldownFloorMs) : this.fatigueFloor();
  }

  private acquire(runId: string): CoordinatorReply {
    const now = Date.now();
    this.requestCount += 1;
    if (this.cooldownUntil && this.requestCount >= this.cooldownUntil) {
      // 冷却期满：压力连击归零，恢复常规疲劳曲线（仍受累积下限约束）
      this.cooldownUntil = 0;
      this.cooldownFloorMs = 0;
      this.pressureStreak = 0;
    }
    this.intervalMs = Math.max(this.intervalMs, this.effectiveFloor());
    const waitMs = Math.max(0, this.nextAllowedAt - now);
    const slot = Math.max(now, this.nextAllowedAt);
    this.nextAllowedAt = slot + this.intervalMs;
    this.lastReservation = { runId, slot };
    return { ok: true, waitMs, intervalMs: this.intervalMs, cooldown: this.inCooldown() };
  }

  private release(runId: string): CoordinatorReply {
    // 只有最后一个预约还没被别的进程接走时才回收，避免把别人的令牌缩回去
    if (this.lastReservation?.runId === runId) {
      this.nextAllowedAt = Math.max(Date.now(), this.lastReservation.slot);
      this.lastReservation = null;
    }
    return { ok: true, intervalMs: this.intervalMs, cooldown: this.inCooldown() };
  }

  private report(request: CoordinatorRequest): CoordinatorReply {
    const status = Number(request.status ?? 0);
    const elapsed = Number(request.elapsedMs ?? 0);
    const pressure = Boolean(request.risk) || RequestCoordinator.isThrottleStatus(status);
    const floor = this.effectiveFloor();
    if (pressure) {
      this.pressureStreak = this.inCooldown() ? this.pressureStreak + 1 : 1;
      const raised = Math.max(
        Math.trunc(this.intervalMs * this.throttleRatio),
        Math.trunc(floor * (1 + 0.25 * this.pressureStreak)),
      );
      this.intervalMs = this.clamp(raised);
      this.cooldownFloorMs = Math.max(floor, Math.trunc(this.intervalMs * 0.85));
      this.cooldownUntil = this.requestCount + Math.min(
        RequestCoordinator.COOLDOWN_REQUESTS + RequestCoordinator.COOLDOWN_EXTEND * (this.pressureStreak - 1),
        RequestCoordinator.COOLDOWN_MAX,
      );
      // 已排队等待的进程一并后推，避免刚退让就被已有令牌撞上去
      this.nextAllowedAt = Math.max(this.nextAllowedAt, Date.now() + this.intervalMs);
    } else if (Number.isFinite(elapsed) && elapsed >= this.slowMs) {
      this.intervalMs = this.clamp(Math.max(Math.trunc(this.intervalMs * this.relaxRatio), floor));
    } else {
      this.intervalMs = this.clamp(Math.max(Math.trunc(this.intervalMs * this.tightenRatio), floor));
    }
    return { ok: true, intervalMs: this.intervalMs, cooldown: this.inCooldown() };
  }

  /** 与 Pacer.is_throttle_status 保持同一口径：403 / 429 / 5xx / 567（雪球安全策略拦截）。 */
  static isThrottleStatus(status: unknown): boolean {
    const code = Number(status);
    if (!Number.isFinite(code)) return false;
    return code === 403 || code === 429 || code === 567 || (code >= 500 && code <= 599);
  }
}
