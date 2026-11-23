const { test, before, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Import the browser's dependency-free ESM module without changing the Node server's module type.
const source = fs.readFileSync(path.join(__dirname, '../src/lib/api.js'), 'utf8');
const originalFetch = globalThis.fetch;
let api;
let setAuth;
let ApiError;

before(async () => {
  ({ api, setAuth, ApiError } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`));
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  setAuth(null, () => {});
});

const unauthorized = () => ({ ok: false, status: 401, json: async () => ({ error: 'Session expired' }) });
const expired = (error) => error instanceof ApiError && error.status === 401 && error.message === 'Session expired';

test('a delayed 401 from account A cannot expire a newly signed-in account B', async () => {
  let finishRequest;
  let expiredA = 0;
  let expiredB = 0;
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/conversations');
    assert.equal(options.headers.Authorization, 'Bearer account-A');
    return new Promise((resolve) => { finishRequest = resolve; });
  };
  setAuth('account-A', () => { expiredA++; });
  const oldRequest = api('/conversations');
  setAuth('account-B', () => { expiredB++; });
  finishRequest(unauthorized());
  await assert.rejects(oldRequest, expired);
  assert.equal(expiredA, 0);
  assert.equal(expiredB, 0);

  globalThis.fetch = async (_url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer account-B');
    return { ok: true, status: 200, json: async () => ({ items: [] }) };
  };
  assert.deepEqual(await api('/conversations'), { items: [] });
});

test('a 401 for the current authenticated account calls its expiration handler', async () => {
  let expirationCalls = 0;
  setAuth('current-account', () => { expirationCalls++; });
  globalThis.fetch = async (_url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer current-account');
    return unauthorized();
  };
  await assert.rejects(api('/auth/me'), expired);
  assert.equal(expirationCalls, 1);
});

test('a delayed anonymous 401 cannot expire an account signed in while it was pending', async () => {
  let finishRequest;
  let expirationCalls = 0;
  setAuth(null, () => {});
  globalThis.fetch = async (_url, options) => {
    assert.equal(options.headers.Authorization, undefined);
    return new Promise((resolve) => { finishRequest = resolve; });
  };
  const anonymousRequest = api('/conversations');
  setAuth('new-account', () => { expirationCalls++; });
  finishRequest(unauthorized());
  await assert.rejects(anonymousRequest, expired);
  assert.equal(expirationCalls, 0);
});
