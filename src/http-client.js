// src/http-client.js
async function fetchWithFallback(urls, options = {}, timeoutMs = 6000) {
  const list = Array.isArray(urls) ? urls.filter(Boolean) : [urls];
  let lastErr = null;

  for (const url of list) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(url, {
        ...options,
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${url}`);
      }
      return res;
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastErr || new Error('All fallback URLs failed');
}

function parseUrlList(envValue, defaultUrls) {
  if (!envValue) return defaultUrls;
  return envValue
    .split(',')
    .map((u) => u.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

module.exports = { fetchWithFallback, parseUrlList };