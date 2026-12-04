const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

// Start with the pre-profile schema in a throwaway directory. Never migrate data/.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sdusell-profile-test-'));
process.env.SDUSELL_DATA = directory;
const legacy = new DatabaseSync(path.join(directory, 'sdusell.db'));
legacy.exec(`
  CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    phone TEXT,
    city TEXT,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE listings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    search_text TEXT NOT NULL DEFAULT '',
    price INTEGER NOT NULL DEFAULT 0,
    category TEXT NOT NULL,
    city TEXT NOT NULL,
    condition TEXT NOT NULL DEFAULT 'used',
    negotiable INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    views INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  INSERT INTO users (id, name, email, phone, city, password_hash)
    VALUES (1, 'Legacy seller', 'legacy@example.test', '+77011234567', 'Almaty', 'preserved-hash');
  INSERT INTO listings (id, user_id, title, description, search_text, price, category, city)
    VALUES (1, 1, 'Existing laptop', 'Keep this description', 'existing laptop', 15000, 'Electronics', 'Almaty');
`);
const originalUser = { ...legacy.prepare('SELECT * FROM users WHERE id = 1').get() };
const originalListing = { ...legacy.prepare('SELECT * FROM listings WHERE id = 1').get() };
legacy.close();

const { server } = require('../server/index');
const { db } = require('../server/db');
const { createSession } = require('../server/auth');
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
let origin;
const tokens = {};

async function request(route, { user = 2, method = 'GET', body } = {}) {
  const headers = {};
  if (user) headers.Authorization = `Bearer ${tokens[user]}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${origin}/api${route}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

before(async () => {
  const insert = db.prepare('INSERT INTO users (id, name, email, phone, city, password_hash) VALUES (?, ?, ?, ?, ?, ?)');
  insert.run(2, 'Profile seller', 'profile@example.test', '+77011234568', 'Almaty', 'unused');
  insert.run(3, 'Other seller', 'other@example.test', '+77011234569', 'Astana', 'unused');
  db.prepare(`INSERT INTO listings (id, user_id, title, search_text, price, category, city)
    VALUES (2, 2, 'Profile laptop', 'profile laptop', 20000, 'Electronics', 'Almaty')`).run();
  for (const id of [1, 2, 3]) tokens[id] = createSession(id);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test('profile migration preserves an existing user and listing and adds optional fields', async () => {
  const user = db.prepare('SELECT * FROM users WHERE id = 1').get();
  assert.deepEqual({ ...user }, { ...originalUser, avatar_url: null });
  const listing = db.prepare('SELECT * FROM listings WHERE id = 1').get();
  assert.deepEqual({ ...listing }, { ...originalListing, listing_type: 'sell', subject: null, course: null });
  const me = await request('/auth/me', { user: 1 });
  assert.equal(me.status, 200);
  assert.equal(me.data.user.name, originalUser.name);
  assert.equal(me.data.user.avatar_url, null);
  const response = await request('/listings/1', { user: null });
  assert.equal(response.status, 200);
  assert.equal(response.data.title, originalListing.title);
  assert.equal(response.data.seller.name, originalUser.name);
});

test('profile changes and avatar uploads are reflected in the session and public seller', async () => {
  const saved = await request('/auth/me', {
    method: 'PUT', body: { name: 'Updated seller', phone: '+7 701 123 45 68', city: 'Astana', avatar: png },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.user.name, 'Updated seller');
  assert.equal(saved.data.user.phone, '+77011234568');
  assert.equal(saved.data.user.city, 'Astana');
  const avatar = saved.data.user.avatar_url;
  assert.match(avatar, /^\/uploads\/[a-f0-9]{24}\.png$/);
  assert.ok(fs.existsSync(path.join(directory, avatar.slice(1))));
  const image = await fetch(`${origin}${avatar}`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'), png.split(',')[1]);
  const me = await request('/auth/me');
  assert.equal(me.data.user.avatar_url, avatar);
  assert.equal(me.data.user.name, 'Updated seller');
  const listing = await request('/listings/2', { user: null });
  assert.equal(listing.status, 200);
  assert.equal(listing.data.seller.avatar_url, avatar);
  assert.equal(listing.data.seller.name, 'Updated seller');

  const retained = await request('/auth/me', {
    method: 'PUT', body: { name: 'Updated seller', phone: '+77011234568', city: 'Astana', avatar },
  });
  assert.equal(retained.status, 200);
  assert.equal(retained.data.user.avatar_url, avatar);
  const removed = await request('/auth/me', {
    method: 'PUT', body: { name: 'Updated seller', phone: '+77011234568', city: 'Astana', avatar: '' },
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.data.user.avatar_url, null);
  assert.equal((await request('/auth/me')).data.user.avatar_url, null);
  assert.equal((await request('/listings/2', { user: null })).data.seller.avatar_url, null);
});

test('another user cannot adopt an avatar and invalid references do not change the profile', async () => {
  const owner = await request('/auth/me', {
    user: 3, method: 'PUT', body: { name: 'Other seller', phone: '+77011234569', city: 'Astana', avatar: png },
  });
  assert.equal(owner.status, 200);
  const original = (await request('/auth/me')).data.user;
  for (const avatar of [owner.data.user.avatar_url, '/uploads/not-an-avatar.png', 'https://example.test/avatar.png', 'data:text/plain;base64,aGVsbG8=', 123]) {
    const rejected = await request('/auth/me', {
      method: 'PUT', body: { name: 'Must not save', phone: '+77011234560', city: 'Kaskelen', avatar },
    });
    assert.equal(rejected.status, 400, String(avatar));
    assert.deepEqual((await request('/auth/me')).data.user, original);
  }
  assert.equal((await request('/auth/me', { user: 3 })).data.user.avatar_url, owner.data.user.avatar_url);
  assert.ok(fs.existsSync(path.join(directory, owner.data.user.avatar_url.slice(1))));
});
