// Limit concurrent full-resolution working sets. The ghost sweep additionally
// bounds its own nested workers. Never shrink inputs to make room for a job.
export function analysisSlots(dimensions, { hardwareConcurrency = 2, deviceMemory } = {}) {
  const pixels = dimensions?.width * dimensions?.height;
  if (!(pixels > 0)) return 1;
  const budgetMiB = deviceMemory <= 2 ? 128 : deviceMemory >= 8 ? 640 : 320;
  const memorySlots = Math.floor(budgetMiB * 1024 ** 2 / (64 * pixels));
  return Math.max(1, Math.min(3, hardwareConcurrency - 1, memorySlots));
}

export class AnalysisQueue {
  pending = new Set();
  runningKeys = new Map();
  completed = new Set();
  cancelled = false;

  constructor(limit, run, settle) {
    this.limit = limit;
    this.run = run;
    this.settle = settle;
  }

  has(key) {
    return this.pending.has(key) || this.runningKeys.has(key);
  }

  get total() {
    return this.completed.size + this.runningKeys.size + this.pending.size;
  }

  enqueue(keys) {
    if (this.cancelled) return;
    for (const key of keys) {
      if (this.has(key)) continue;
      this.completed.delete(key);
      this.pending.add(key);
    }
    this.pump();
  }

  restart(key) {
    // Wait for the previous invocation to release its worker before replacing it.
    const active = this.runningKeys.get(key);
    if (active) active.abort();
    else this.enqueue([key]);
  }

  cancel() {
    this.cancelled = true;
    this.pending.clear();
    for (const controller of this.runningKeys.values()) controller.abort();
  }

  pump() {
    while (!this.cancelled && this.runningKeys.size < this.limit && this.pending.size) {
      // On memory-constrained devices, do the long sweep last. With spare
      // capacity start it early and let other slots drain the remaining work.
      const key = this.limit === 1
        ? [...this.pending].find(k => k !== "jpeg-compression") ?? "jpeg-compression"
        : this.pending.values().next().value;
      this.pending.delete(key);
      const controller = new AbortController();
      this.runningKeys.set(key, controller);
      void this.execute(key, controller.signal);
    }
  }

  async execute(key, signal) {
    let error;
    try {
      await this.run(key, signal);
    } catch (cause) {
      error = cause;
    }
    this.runningKeys.delete(key);
    if (this.cancelled) return;
    if (signal.aborted) this.pending.add(key);
    else this.completed.add(key);
    try {
      this.settle(key, error, signal.aborted);
    } finally {
      this.pump();
    }
  }
}
