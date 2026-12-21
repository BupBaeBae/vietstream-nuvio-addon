// src/circuit-breaker.js
const DEFAULT_FAILURE_THRESHOLD = Number(process.env.CB_FAILURE_THRESHOLD) || 3;
const DEFAULT_COOLDOWN_MS = Number(process.env.CB_COOLDOWN_MS) || 3 * 60 * 1000; // 3 phút

class CircuitBreaker {
  constructor(name, options = {}) {
    this.name = name;
    this.failureThreshold = options.failureThreshold || DEFAULT_FAILURE_THRESHOLD;
    this.cooldownMs = options.cooldownMs || DEFAULT_COOLDOWN_MS;
    this.failures = 0;
    this.lastFailureAt = 0;
    this.lastSuccessAt = 0;
    this.lastError = null;
    this.lastLatencyMs = null;
    this.state = 'CLOSED'; // CLOSED (bình thường) | OPEN (tạm ngắt) | HALF_OPEN (thử lại)
  }

  canRequest() {
    if (this.state === 'CLOSED') return true;
    if (this.state === 'OPEN') {
      if (Date.now() - this.lastFailureAt >= this.cooldownMs) {
        this.state = 'HALF_OPEN';
        return true;
      }
      return false;
    }
    return true; // HALF_OPEN cho phép 1 request thử
  }

  recordSuccess(latencyMs) {
    this.failures = 0;
    this.state = 'CLOSED';
    this.lastSuccessAt = Date.now();
    this.lastLatencyMs = latencyMs;
    this.lastError = null;
  }

  recordFailure(err, latencyMs) {
    this.failures += 1;
    this.lastFailureAt = Date.now();
    this.lastLatencyMs = latencyMs;
    this.lastError = err?.message || String(err);

    if (this.failures >= this.failureThreshold || this.state === 'HALF_OPEN') {
      this.state = 'OPEN';
    }
  }

  getStatus() {
    return {
      name: this.name,
      state: this.state,
      failures: this.failures,
      lastLatencyMs: this.lastLatencyMs,
      lastError: this.lastError,
      lastSuccessAt: this.lastSuccessAt ? new Date(this.lastSuccessAt).toISOString() : null,
      lastFailureAt: this.lastFailureAt ? new Date(this.lastFailureAt).toISOString() : null,
    };
  }
}

const registry = new Map();

function getBreaker(name) {
  if (!registry.has(name)) {
    registry.set(name, new CircuitBreaker(name));
  }
  return registry.get(name);
}

function getAllBreakerStatuses() {
  return Array.from(registry.values()).map((b) => b.getStatus());
}

module.exports = { CircuitBreaker, getBreaker, getAllBreakerStatuses };