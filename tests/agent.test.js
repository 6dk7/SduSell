const { test, before, beforeEach, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sdusell-agent-test-'));
process.env.SDUSELL_DATA = directory;
const { server } = require('../server/index');
const { db } = require('../server/db');
const { createSession } = require('../server/auth');
const aiAgent = require('../server/aiAgent');

let origin;
let token;
const originalFetch = globalThis.fetch;
const originalGeminiKey = process.env.GEMINI_API_KEY;
const originalGoogleKey = process.env.GOOGLE_API_KEY;

function seedListing({ id, userId = 2, title, description = '', price = 10000, category = 'Electronics', city = 'Kaskelen', condition = 'used', status = 'active', listingType = 'sell' }) {
  db.prepare(`
    INSERT INTO listings (id, user_id, title, description, search_text, price, category, city, condition, listing_type, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, userId, title, description, `${title} ${description}`.toLowerCase(), price, category, city, condition, listingType, status);
}

before(async () => {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
  db.exec('DELETE FROM users;');
  const insert = db.prepare('INSERT INTO users (id, name, email, city, password_hash) VALUES (?, ?, ?, ?, ?)');
  insert.run(1, 'Buyer', 'buyer@sdusell.kz', 'Kaskelen', 'unused');
  insert.run(2, 'Daniyar', 'daniyar@sdusell.kz', 'Kaskelen', 'unused');
  token = createSession(1);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

after(async () => {
  if (originalGeminiKey !== undefined) process.env.GEMINI_API_KEY = originalGeminiKey;
  if (originalGoogleKey !== undefined) process.env.GOOGLE_API_KEY = originalGoogleKey;
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test('GET /api/agent/status reports server key state without leaking the secret', async () => {
  const res1 = await fetch(`${origin}/api/agent/status`);
  assert.equal(res1.status, 200);
  const body1 = await res1.json();
  assert.equal(body1.serverKeyConfigured, false);
  assert.equal(body1.defaultModel, 'gemini-2.5-flash');
  assert.ok(Array.isArray(body1.availableModels) && body1.availableModels.includes('gemini-2.5-flash'));

  process.env.GEMINI_API_KEY = 'AIzaSySecretServerKeyValue123';
  const res2 = await fetch(`${origin}/api/agent/status`);
  const text2 = await res2.text();
  assert.equal(res2.status, 200);
  assert.equal(JSON.parse(text2).serverKeyConfigured, true);
  assert.equal(text2.includes('AIzaSySecretServerKeyValue123'), false);
});

test('POST /api/agent/find validates missing API key and empty query', async () => {
  const missingKey = await fetch(`${origin}/api/agent/find`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'Find me a laptop' }),
  });
  assert.equal(missingKey.status, 400);

  const emptyMsg = await fetch(`${origin}/api/agent/find`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-gemini-api-key': 'AIzaSyValidLookingKey12345' },
    body: JSON.stringify({ message: '   ' }),
  });
  assert.equal(emptyMsg.status, 400);
});

test('marketplace tools search Cyrillic/English listings, exclude sold items, and inspect details', () => {
  seedListing({ id: 10, title: 'Ноутбук Lenovo IdeaPad 3', description: '16 GB RAM, для учёбы и кода', price: 215000, category: 'Electronics', city: 'Kaskelen' });
  seedListing({ id: 11, title: 'MacBook Air M1', description: 'Sold item', price: 320000, category: 'Electronics', city: 'Almaty', status: 'sold' });
  seedListing({ id: 12, title: 'Ищу ноутбук', description: 'Куплю недорого', price: 150000, category: 'Electronics', city: 'Kaskelen', listingType: 'wanted' });

  const stats = aiAgent.getMarketplaceStats();
  assert.equal(stats.totalActive, 1);
  assert.equal(stats.byCategory[0].category, 'Electronics');

  const search = aiAgent.searchListings({ query: 'ноутбук', maxPrice: 250000 });
  assert.equal(search.count, 1);
  assert.equal(search.listings[0].id, 10);

  const details = aiAgent.getListingDetails({ listingId: 10 });
  assert.equal(details.title, 'Ноутбук Lenovo IdeaPad 3');
  assert.equal(details.seller_name, 'Daniyar');

  const soldDetails = aiAgent.getListingDetails({ listingId: 11 });
  assert.ok(soldDetails.error);
});

test('POST /api/agent/find runs multi-step Gemini tool calling and filters unverified IDs', async () => {
  seedListing({ id: 21, title: 'Ноутбук Lenovo IdeaPad 3', description: '16 GB RAM, 512 SSD, great for coding', price: 215000, category: 'Electronics', city: 'Kaskelen' });
  seedListing({ id: 22, title: 'MacBook Air M1', description: '256 GB, battery 94%', price: 330000, category: 'Electronics', city: 'Almaty' });
  seedListing({ id: 23, title: 'Sold Laptop', description: 'Already gone', price: 180000, category: 'Electronics', city: 'Kaskelen', status: 'sold' });
  db.prepare('INSERT INTO favorites (user_id, listing_id) VALUES (?, ?)').run(1, 21);

  const geminiCalls = [];
  globalThis.fetch = async (url, options) => {
    const target = String(url);
    if (!target.startsWith('https://generativelanguage.googleapis.com/')) {
      return originalFetch(url, options);
    }
    geminiCalls.push({ url: target, headers: options.headers, body: JSON.parse(options.body) });

    if (geminiCalls.length === 1) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              role: 'model',
              parts: [
                { functionCall: { name: 'search_listings', args: { category: 'Electronics', maxPrice: 260000 } } },
                { functionCall: { name: 'get_listing_details', args: { listingId: 21 } } },
              ],
            },
          }],
        }),
      };
    }

    // Verify tool responses were appended in turn 2
    const lastTurn = JSON.parse(options.body).contents.at(-1);
    assert.equal(lastTurn.parts.length, 2);
    assert.equal(lastTurn.parts[0].functionResponse.name, 'search_listings');
    assert.equal(lastTurn.parts[0].functionResponse.response.result.listings[0].id, 21);

    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          content: {
            role: 'model',
            parts: [{
              functionCall: {
                name: 'submit_recommendations',
                args: {
                  reply: 'The Lenovo IdeaPad 3 in Kaskelen is the best fit under your 260,000 ₸ budget.',
                  recommendations: [
                    { listingId: 21, matchScore: 96, badge: 'Best match', reason: '16 GB RAM and right in Kaskelen near SDU.' },
                    { listingId: 23, matchScore: 80, badge: 'Sold should drop', reason: 'Should be filtered out because sold.' },
                    { listingId: 9999, matchScore: 50, badge: 'Fake should drop', reason: 'Hallucinated ID.' },
                  ],
                  followUpQuestions: ['Show options up to 350,000 ₸', 'Only MacBooks'],
                },
              },
            }],
          },
        }],
      }),
    };
  };

  const res = await fetch(`${origin}/api/agent/find`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'x-gemini-api-key': 'AIzaSyUserProvidedTestKey999',
    },
    body: JSON.stringify({
      message: 'I need a coding laptop near SDU under 260000 tenge',
      model: 'gemini-2.5-flash',
    }),
  });

  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(geminiCalls.length, 2);
  assert.equal(geminiCalls[0].headers['x-goog-api-key'], 'AIzaSyUserProvidedTestKey999');
  assert.match(data.reply, /Lenovo IdeaPad 3/);
  assert.equal(data.recommendations.length, 1);
  assert.equal(data.recommendations[0].listing.id, 21);
  assert.equal(data.recommendations[0].listing.favorited, true);
  assert.equal(data.recommendations[0].matchScore, 96);
  assert.equal(data.recommendations[0].badge, 'Best match');
  assert.deepEqual(data.followUpQuestions, ['Show options up to 350,000 ₸', 'Only MacBooks']);
  assert.equal(data.steps.length, 2);
});

test('Gemini unauthorized errors return 401 without exposing the key', async () => {
  const secretKey = 'AIzaSyBadKeyDoNotEchoBack';
  await assert.rejects(
    aiAgent.runProductFinder({
      message: 'laptop',
      apiKey: secretKey,
      fetchFn: async () => ({
        ok: false,
        status: 403,
        json: async () => ({ error: { message: `API key not valid: ${secretKey}` } }),
      }),
    }),
    (err) => err instanceof aiAgent.AgentError && err.status === 401 && !err.message.includes(secretKey),
  );
});
