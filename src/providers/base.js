// src/providers/base.js
'use strict';

const { getBreaker } = require('../circuit-breaker');
const { getJson, detectAudio, parseEpNum, qualityFromText } = require('../utils');
const { CONFIG } = require('../config');

class BaseProvider {
  constructor(cfg = {}, options = {}) {
    // Tương thích cả kiểu gọi cũ super(cfg) lẫn kiểu mới super(name, options)
    if (typeof cfg === 'string') {
      this.cfg = { id: cfg, name: cfg, ...options };
    } else {
      this.cfg = cfg || {};
    }

    this.id = this.cfg.id || this.cfg.name || 'unknown';
    this.name = this.cfg.name || this.id;
    this.prefix = this.cfg.prefix || `${this.id}_`;
    this.timeoutMs = this.cfg.timeout || CONFIG.timeout || 8000;
    this.breaker = getBreaker(this.id);
  }

  get headers() {
    return {
      'User-Agent': CONFIG.userAgent,
      Referer: this.cfg.referer || this.cfg.apiUrl || '',
      Accept: 'application/json, text/plain, */*'
    };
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
   * Hàm gọi JSON mặc định mà kkphim, k20, ophim, phim4k, tophim dùng
   */
  async request(url, opts = {}) {
    return getJson(url, {
      headers: { ...this.headers, ...(opts.headers || {}) },
      timeout: opts.timeout || this.timeoutMs,
      ...opts,
    });
  }

  log(level, event, meta = {}) {
    if (process.env.DEBUG !== '1' && level === 'info') return;
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        level,
        provider: this.id,
        event,
        ...meta,
      })
    );
  }

  // --- Các helper chung mà 8 provider con gọi tới ---

  videosFromServers(servers = [], idPrefix = '') {
    const videos = [];
    const seen = new Set();
    for (const s of servers) {
      for (const item of s.items || []) {
        const epNum = parseEpNum(item.name || item.slug);
        if (!epNum || seen.has(epNum)) continue;
        seen.add(epNum);
        videos.push({
          id: `${idPrefix}:1:${epNum}`,
          title: item.name || `Tập ${epNum}`,
          season: 1,
          episode: epNum,
          released: new Date().toISOString(),
        });
      }
    }
    return videos.sort((a, b) => a.episode - b.episode);
  }

  pickEpisode(items = [], epNum = 1, isMovie = false) {
    if (!items.length) return null;
    if (isMovie) {
      return items.find((e) => /full/i.test(`${e.name} ${e.slug}`)) || items[0];
    }
    return (
      items.find((e) => parseEpNum(e.name) === epNum || parseEpNum(e.slug) === epNum) ||
      items[epNum - 1] ||
      null
    );
  }

  makeStream({ movieName, epLabel, audio, quality, url, externalUrl, headers }) {
    const q = qualityFromText(quality || '', 'HD');
    const a = audio || 'Vietsub';
    const stream = {
      name: `${this.name}\n${q} · ${a}`,
      title: `${movieName || ''}${epLabel ? ` · ${epLabel}` : ''}`.trim(),
      behaviorHints: { notWebReady: false },
    };
    if (url) stream.url = url;
    if (externalUrl) stream.externalUrl = externalUrl;
    if (headers) {
      stream.behaviorHints.proxyHeaders = { request: headers };
    }
    Object.defineProperty(stream, '_providerId', { value: this.id, enumerable: false });
    return stream;
  }

  extractStreamItem(ep) {
    if (ep && ep.m3u8) return { url: ep.m3u8 };
    if (ep && ep.embed) return { externalUrl: ep.embed };
    return null;
  }

  async streamsFromDetail(d, { season, episode } = {}) {
    const isMovie = d.type !== 'series';
    const epNum = isMovie ? null : parseInt(episode, 10) || 1;
    const streams = [];
    for (const server of d.servers || []) {
      const ep = this.pickEpisode(server.items, epNum, isMovie);
      if (!ep) continue;
      const src = await this.extractStreamItem(ep);
      if (!src) continue;
      const audio = detectAudio(
        server.serverName,
        detectAudio(`${d.name || ''} ${d.lang || ''}`, 'Vietsub')
      );
      streams.push(
        this.makeStream({
          movieName: d.name,
          epLabel: isMovie ? ep.name || 'Full' : `Tập ${epNum}`,
          audio,
          quality: d.quality,
          url: src.url,
          externalUrl: src.externalUrl,
          headers: src.headers || { 'User-Agent': CONFIG.userAgent, Referer: this.cfg.referer },
        })
      );
    }
    return streams;
  }

  matchCandidates(hits = [], { title, year } = {}) {
    const norm = (s) =>
      String(s || '')
        .toLowerCase()
        .replace(/\(thuyết minh\)|\(lồng tiếng\)|\(vietsub\)/gi, '')
        .replace(/[^a-z0-9\u00C0-\u1EF9]+/g, ' ')
        .trim();
    const target = norm(title);
    return hits.filter((it) => {
      const n1 = norm(it.name);
      const n2 = norm(it.originalName);
      const nameOk =
        n1 === target || n2 === target || n1.includes(target) || n2.includes(target);
      const yearOk =
        !year || !it.year || Math.abs(parseInt(it.year, 10) - parseInt(year, 10)) <= 1;
      return nameOk && yearOk;
    });
  }

  async search() {
    throw new Error(`[${this.name}] search() is not implemented`);
  }

  async listCatalog() {
    return [];
  }

  async detail() {
    return null;
  }

  async streamsFromSlug() {
    return [];
  }
}

module.exports = BaseProvider;