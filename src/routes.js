// src/routes.js
const express = require('express');
const { getAllBreakerStatuses } = require('./circuit-breaker');

/**
 * Helper gắn Vercel Edge Cache header
 */
function setEdgeCache(res, sMaxAge = 300, staleWhileRevalidate = 600) {
  res.setHeader(
    'Cache-Control',
    `public, s-maxage=${sMaxAge}, stale-while-revalidate=${staleWhileRevalidate}`
  );
}

/**
 * Khởi tạo router với danh sách providers và manifest từ server.js
 */
function createRouter({ providers = [], manifest = {}, hlsProxy = null }) {
  const router = express.Router();

  // 1. Health check cho developer (không cache để xem trạng thái real-time)
  router.get('/health/providers', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      providers: getAllBreakerStatuses(),
    });
  });

  // 2. Stremio / Nuvio Manifest
  router.get('/manifest.json', (req, res) => {
    setEdgeCache(res, 3600, 86400); // Cache 1 giờ
    res.json(manifest);
  });

  // 3. Catalog (hỗ trợ cả /catalog/:type/:id.json và /catalog/:type/:id/:extra.json)
  const handleCatalog = async (req, res) => {
    const { type, id, extra = '' } = req.params;
    const extraParams = Object.fromEntries(new URLSearchParams(extra));

    const results = await Promise.allSettled(
      providers.map((p) =>
        p.execute('listCatalog', () =>
          extraParams.search
            ? p.search(extraParams.search, type, extraParams)
            : p.listCatalog(id, extraParams, type)
        )
      )
    );

    const metas = [];
    for (const r of results) {
      if (r.status === 'fulfilled' && Array.isArray(r.value)) {
        metas.push(...r.value);
      }
    }

    setEdgeCache(res, 300, 600); // Cache 5 phút trên Vercel Edge
    res.json({ metas });
  };

  router.get('/catalog/:type/:id.json', handleCatalog);
  router.get('/catalog/:type/:id/:extra.json', handleCatalog);

  // 4. Meta + danh sách tập
  router.get('/meta/:type/:id.json', async (req, res) => {
    const { type, id } = req.params;
    const provider = providers.find((p) => id.startsWith(p.prefix));

    if (!provider) {
      setEdgeCache(res, 60, 120);
      return res.json({ meta: null });
    }

    const slug = id.slice(provider.prefix.length);
    const meta = await provider.execute('detail', () => provider.detail(slug, type));

    setEdgeCache(res, 600, 1800); // Cache 10 phút
    res.json({ meta: meta || null });
  });

  // 5. Streams (phim lẻ & phim bộ)
  router.get('/stream/:type/:id.json', async (req, res) => {
    const { type, id } = req.params;

    // Trường hợp gọi trực tiếp theo prefix nguồn (VD: kk_slug, nc_slug...)
    const matchedProvider = providers.find((p) => id.startsWith(p.prefix));
    if (matchedProvider) {
      const raw = id.slice(matchedProvider.prefix.length);
      const [slug, season, episode] = raw.split(':');
      const data = await matchedProvider.execute('streamsFromSlug', () =>
        matchedProvider.streamsFromSlug(slug, type, Number(season) || 1, Number(episode) || 1)
      );
      setEdgeCache(res, 180, 300);
      return res.json({ streams: Array.isArray(data) ? data : [] });
    }

    // Trường hợp gọi theo IMDb ID (tt...) -> gọi song song tất cả provider
    const [imdbId, season, episode] = id.split(':');
    const results = await Promise.allSettled(
      providers.map((p) =>
        p.execute('streamsByImdb', () =>
          typeof p.streamsByImdb === 'function'
            ? p.streamsByImdb(imdbId, type, Number(season) || 1, Number(episode) || 1)
            : p.streamsFromSlug(imdbId, type, Number(season) || 1, Number(episode) || 1)
        )
      )
    );

    const streams = [];
    for (const r of results) {
      if (r.status === 'fulfilled' && Array.isArray(r.value)) {
        streams.push(...r.value);
      }
    }

    setEdgeCache(res, 120, 300); // Cache 2 phút để giảm tải Vercel serverless
    res.json({ streams });
  });

  // 6. HLS Proxy routes (nếu server.js truyền module hls-proxy vào)
  if (hlsProxy && typeof hlsProxy.handleManifest === 'function') {
    router.get('/hls/manifest.m3u8', hlsProxy.handleManifest);
  }
  if (hlsProxy && typeof hlsProxy.handleSegment === 'function') {
    router.get('/hls/seg', hlsProxy.handleSegment);
  }

  return router;
}

module.exports = { createRouter };