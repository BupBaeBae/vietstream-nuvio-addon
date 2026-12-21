// src/hls-proxy.js
const { Readable } = require('node:stream');

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function isValidHttpUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function buildUpstreamHeaders(ref) {
  const headers = { 'User-Agent': DEFAULT_UA };
  if (ref && isValidHttpUrl(ref)) {
    headers.Referer = ref;
    try {
      headers.Origin = new URL(ref).origin;
    } catch {
      // ignore invalid origin
    }
  }
  return headers;
}

/**
 * Viết lại các đường dẫn segment/playlist con bên trong file .m3u8
 * để trỏ về /hls/manifest.m3u8 hoặc /hls/seg
 */
function rewritePlaylist(playlistText, baseUrl, ref, proxyOrigin) {
  const lines = playlistText.split(/\r?\n/);
  const encodedRef = ref ? `&ref=${encodeURIComponent(ref)}` : '';

  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;

      // Xử lý thẻ URI="..." (VD: #EXT-X-KEY, #EXT-X-MAP)
      if (trimmed.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/g, (_, rawUri) => {
          const abs = new URL(rawUri, baseUrl).toString();
          return `URI="${proxyOrigin}/hls/seg?url=${encodeURIComponent(abs)}${encodedRef}"`;
        });
      }

      const absUrl = new URL(trimmed, baseUrl).toString();
      const isPlaylist = /\.m3u8(\?|$)/i.test(absUrl);
      const endpoint = isPlaylist ? '/hls/manifest.m3u8' : '/hls/seg';
      return `${proxyOrigin}${endpoint}?url=${encodeURIComponent(absUrl)}${encodedRef}`;
    })
    .join('\n');
}

async function handleManifest(req, res) {
  const { url, ref = '' } = req.query;
  if (!url || !isValidHttpUrl(url)) {
    return res.status(400).json({ error: 'Invalid or missing url parameter' });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const upstream = await fetch(url, {
      headers: buildUpstreamHeaders(ref),
      signal: controller.signal,
    });

    if (!upstream.ok) {
      return res.status(upstream.status).send(`Upstream error: ${upstream.status}`);
    }

    const text = await upstream.text();
    const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'https';
    const proxyOrigin = `${protocol}://${req.get('host')}`;
    const rewritten = rewritePlaylist(text, url, ref, proxyOrigin);

    res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
    res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=60');
    res.setHeader('Access-Control-Allow-Origin', '*');
    return res.send(rewritten);
  } catch (err) {
    return res.status(502).json({ error: err?.message || 'Proxy manifest failed' });
  } finally {
    clearTimeout(timer);
  }
}

async function handleSegment(req, res) {
  const { url, ref = '' } = req.query;
  if (!url || !isValidHttpUrl(url)) {
    return res.status(400).json({ error: 'Invalid or missing url parameter' });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);

  try {
    const upstream = await fetch(url, {
      headers: buildUpstreamHeaders(ref),
      signal: controller.signal,
    });

    if (!upstream.ok) {
      return res.status(upstream.status).send(`Upstream error: ${upstream.status}`);
    }

    const contentType = upstream.headers.get('content-type') || 'video/MP2T';
    res.setHeader('Content-Type', contentType);
    // Segment video hầu như không đổi -> cache lâu hơn trên Edge để giảm tải
    res.setHeader('Cache-Control', 'public, max-age=3600, s-maxage=86400');
    res.setHeader('Access-Control-Allow-Origin', '*');

    if (upstream.body) {
      Readable.fromWeb(upstream.body).pipe(res);
    } else {
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.end(buf);
    }
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).json({ error: err?.message || 'Proxy segment failed' });
    }
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { handleManifest, handleSegment, rewritePlaylist };