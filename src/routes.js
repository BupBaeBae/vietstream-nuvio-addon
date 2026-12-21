// src/routes.js
'use strict';

const express = require('express');
const { getAllBreakerStatuses } = require('./circuit-breaker');
const { CONFIG, PROVIDERS } = require('./config');
const hlsProxy = require('./hls-proxy');

// Import toàn bộ 8 provider trong src/providers/
const { KKphimProvider } = require('./providers/kkphim');
const { K20Provider } = require('./providers/k20');
const { NguoncProvider } = require('./providers/nguonc');
const { OphimProvider } = require('./providers/ophim');
const { Phim4kProvider } = require('./providers/phim4k');
const { TophimProvider } = require('./providers/tophim');
const { VnstreamProvider } = require('./providers/vnstream');
const { Xem20Provider } = require('./providers/xem20');

const PROVIDER_CLASSES = {
  kkphim: KKphimProvider,
  k20: K20Provider,
  nguonc: NguoncProvider,
  ophim: OphimProvider,
  phim4k: Phim4kProvider,
  tophim: TophimProvider,
  vnstream: VnstreamProvider,
  xem20: Xem20Provider,
};

function loadProviders() {
  const cfgs = PROVIDERS || {};
  const list = [];

  for (const [id, Cls] of Object.entries(PROVIDER_CLASSES)) {
    const cfg = cfgs[id];
    if (!cfg || cfg.enabled === false) continue;
    try {
      list.push(new Cls({ id, ...cfg }));
    } catch (err) {
      console.error(`[routes] Failed to init provider "${id}":`, err.message);
    }
  }
  return list;
}

let manifest = {};
try {
  const manifestMod = require('./manifest');
  if (typeof manifestMod === 'function') {
    manifest = manifestMod();
  } else if (typeof manifestMod.buildManifest === 'function') {
    manifest = manifestMod.buildManifest();
  } else if (manifestMod.manifest && manifestMod.manifest.id) {
    manifest = manifestMod.manifest;
  } else if (manifestMod.id) {
    manifest = manifestMod;
  } else {
    manifest = {
      ...CONFIG.manifest,
      resources: ['catalog', 'meta', 'stream'],
      types: ['movie', 'series'],
      idPrefixes: ['tt', 'kk_', 'k20_', 'nc_', 'op_', 'p4k_', 'tp_', 'vn_', 'x20_'],
      catalogs: [
        { type: 'movie', id: 'kkphim-phim-le', name: 'Phim lẻ (Việt)', extra: [{ name: 'search' }, { name: 'skip' }] },
        { type: 'series', id: 'kkphim-phim-bo', name: 'Phim bộ (Việt)', extra: [{ name: 'search' }, { name: 'skip' }] },
      ],
    };
  }
} catch (err) {
  console.error('[routes] Failed to load manifest:', err.message);
  manifest = {
    ...CONFIG.manifest,
    resources: ['catalog', 'meta', 'stream'],
    types: ['movie', 'series'],
    idPrefixes: ['tt', 'kk_', 'k20_', 'nc_', 'op_', 'p4k_', 'tp_', 'vn_', 'x20_'],
    catalogs: [
      { type: 'movie', id: 'kkphim-phim-le', name: 'Phim lẻ (Việt)', extra: [{ name: 'search' }, { name: 'skip' }] },
      { type: 'series', id: 'kkphim-phim-bo', name: 'Phim bộ (Việt)', extra: [{ name: 'search' }, { name: 'skip' }] },
    ],
  };
}

function setEdgeCache(res, sMaxAge = 300, staleWhileRevalidate = 600) {
  res.setHeader(
    'Cache-Control',
    `public, s-maxage=${sMaxAge}, stale-while-revalidate=${staleWhileRevalidate}`
  );
}

function createRouter({ providers = [], manifest: manifestData = {}, hlsProxy: proxy = null }) {
  const router = express.Router();

  // 0. Trang chủ / trạng thái nhanh
  router.get('/', (req, res) => {
    setEdgeCache(res, 60, 120);
    res.json({
      name: manifestData.name || 'VietStream',
      status: 'ok',
      providersCount: providers.length,
      manifest: '/manifest.json',
      health: '/health/providers',
    });
  });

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
    setEdgeCache(res, 3600, 86400);
    res.json(manifestData);
  });

  // 3. Catalog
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

    setEdgeCache(res, 300, 600);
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

    setEdgeCache(res, 600, 1800);
    res.json({ meta: meta || null });
  });

  // 5. Streams (phim lẻ & phim bộ)
  router.get('/stream/:type/:id.json', async (req, res) => {
    const { type, id } = req.params;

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

    setEdgeCache(res, 120, 300);
    res.json({ streams });
  });

  // 6. HLS Proxy routes
  if (proxy && typeof proxy.handleManifest === 'function') {
    router.get('/hls/manifest.m3u8', proxy.handleManifest);
  }
  if (proxy && typeof proxy.handleSegment === 'function') {
    router.get('/hls/seg', proxy.handleSegment);
  }

  return router;
}

const activeProviders = loadProviders();
const router = createRouter({
  providers: activeProviders,
  manifest,
  hlsProxy,
});

router.createRouter = createRouter;
module.exports = router;