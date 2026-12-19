/** Per-user rate limiting and per-user operation locks (server-side). */

export class BusyError extends Error {
  constructor(message = 'هناك عملية جارية بالفعل، يرجى الانتظار.') {
    super(message);
    this.name = 'BusyError';
  }
}

export class RateLimiter {
  constructor({ windowMs = 60000, max = 30 } = {}) {
    this.windowMs = windowMs;
    this.max = max;
    this.hits = new Map();
    this.locks = new Set();
  }

  check(key, now = Date.now()) {
    const bucket = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs);
    if (bucket.length >= this.max) {
      const retryAfterMs = Math.max(0, this.windowMs - (now - bucket[0]));
      this.hits.set(key, bucket);
      return { allowed: false, retryAfterMs };
    }
    bucket.push(now);
    this.hits.set(key, bucket);
    if (this.hits.size > 5000) this.prune(now);
    return { allowed: true, retryAfterMs: 0 };
  }

  prune(now = Date.now()) {
    for (const [key, bucket] of this.hits) {
      const fresh = bucket.filter((t) => now - t < this.windowMs);
      if (fresh.length === 0) this.hits.delete(key);
      else this.hits.set(key, fresh);
    }
  }

  reset() {
    this.hits.clear();
    this.locks.clear();
  }

  isLocked(key) {
    return this.locks.has(key);
  }

  async withLock(key, fn) {
    if (this.locks.has(key)) throw new BusyError();
    this.locks.add(key);
    try {
      return await fn();
    } finally {
      this.locks.delete(key);
    }
  }
}
