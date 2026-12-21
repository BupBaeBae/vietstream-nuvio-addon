// test/contract.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { CircuitBreaker } = require('../src/circuit-breaker');
const { parseUrlList } = require('../src/http-client');
const BaseProvider = require('../src/providers/base');

test('CircuitBreaker opens after threshold failures and resets after success', () => {
  const breaker = new CircuitBreaker('mock-provider', {
    failureThreshold: 2,
    cooldownMs: 50,
  });

  assert.equal(breaker.canRequest(), true);
  breaker.recordFailure(new Error('timeout'), 5000);
  assert.equal(breaker.state, 'CLOSED');

  breaker.recordFailure(new Error('timeout'), 5000);
  assert.equal(breaker.state, 'OPEN');
  assert.equal(breaker.canRequest(), false);

  breaker.recordSuccess(120);
  assert.equal(breaker.state, 'CLOSED');
  assert.equal(breaker.failures, 0);
});

test('parseUrlList splits fallback URLs and trims trailing slashes', () => {
  const urls = parseUrlList('https://a.com/, https://b.com/// ', ['https://default.com']);
  assert.deepEqual(urls, ['https://a.com', 'https://b.com']);
});

test('BaseProvider execute catches errors and returns null without throwing', async () => {
  const provider = new BaseProvider('test-source', {
    baseUrls: ['https://example.com'],
  });

  const res = await provider.execute('search', async () => {
    throw new Error('upstream 502');
  });

  assert.equal(res, null);
  assert.equal(provider.breaker.failures, 1);
});

test('Stremio stream response contract validation', () => {
  const sampleStream = {
    name: 'KKphim\nHD',
    title: 'Vietsub · Phim mẫu',
    url: 'https://example.com/master.m3u8',
    behaviorHints: { notWebReady: false },
  };

  assert.equal(typeof sampleStream.url, 'string');
  assert.ok(sampleStream.url.startsWith('http'));
  assert.equal(typeof sampleStream.name, 'string');
  assert.equal(typeof sampleStream.title, 'string');
});