// src/providers/base.js
const { getBreaker } = require('../circuit-breaker');
const { fetchWithFallback } = require('../http-client');

class BaseProvider {
  constructor(name, options = {}) {
    this.name = name;
    this.prefix = options.prefix || `${name}_`;
    this.baseUrls = Array.isArray(options.baseUrls)
      ? options.baseUrls.filter(Boolean)
      : [options.baseUrl].filter(Boolean);
    this.timeoutMs = options.timeoutMs || Number(process.env.TIMEOUT) || 8000;
    this.streamTimeoutMs = options.streamTimeoutMs || Number(process.env.TIMEOUT_STREAM) || 9000;
    this.breaker = getBreaker(this.name);
  }

  /**
   * Thực thi tác vụ với Circuit Breaker và structured JSON logging
   */
  async execute(action, fn) {
    if (!this.breaker.canRequest()) {
      this.log('warn', 'circuit_open', { action });
      return null;
    }

    const start = Date.now();
    try {
      const result = await fn();
      const durationMs = Date.now() - start;
      this.breaker.recordSuccess(durationMs);
      this.log('info', 'request_ok', { action, durationMs });
      return result;
    } catch (err) {
      const durationMs = Date.now() - start;
      this.breaker.recordFailure(err, durationMs);
      this.log('error', 'request_failed', {
        action,
        durationMs,
        error: err?.message || String(err),
      });
      return null;
    }
  }

  /**
   * Gọi HTTP GET/POST tự động thử fallback domains + AbortController timeout
   */
  async requestJson(pathOrUrls, options = {}, timeoutMs = this.timeoutMs) {
    const urls = Array.isArray(pathOrUrls)
      ? pathOrUrls
      : this.baseUrls.map((base) => {
          const cleanBase = base.replace(/\/+$/, '');
          const cleanPath = String(pathOrUrls).startsWith('/')
            ? pathOrUrls
            : `/${pathOrUrls}`;
          return `${cleanBase}${cleanPath}`;
        });

    const res = await fetchWithFallback(urls, options, timeoutMs);
    return res.json();
  }

  async requestText(pathOrUrls, options = {}, timeoutMs = this.timeoutMs) {
    const urls = Array.isArray(pathOrUrls)
      ? pathOrUrls
      : this.baseUrls.map((base) => {
          const cleanBase = base.replace(/\/+$/, '');
          const cleanPath = String(pathOrUrls).startsWith('/')
            ? pathOrUrls
            : `/${pathOrUrls}`;
          return `${cleanBase}${cleanPath}`;
        });

    const res = await fetchWithFallback(urls, options, timeoutMs);
    return res.text();
  }

  log(level, event, meta = {}) {
    if (process.env.DEBUG !== '1' && level === 'info') return;
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        level,
        provider: this.name,
        event,
        ...meta,
      })
    );
  }

  // --- Các hàm bắt buộc provider con phải override ---

  async search(/* query */) {
    throw new Error(`[${this.name}] search(query) is not implemented`);
  }

  async listCatalog(/* kind, extra */) {
    throw new Error(`[${this.name}] listCatalog(kind, extra) is not implemented`);
  }

  async detail(/* slug */) {
    throw new Error(`[${this.name}] detail(slug) is not implemented`);
  }

  async streamsFromSlug(/* slug, type, season, episode */) {
    throw new Error(`[${this.name}] streamsFromSlug(...) is not implemented`);
  }
}

module.exports = BaseProvider;