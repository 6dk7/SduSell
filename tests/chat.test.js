const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

// Every test process gets its own database; never write to the developer's data.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sdusell-chat-test-'));
process.env.SDUSELL_DATA = directory;
const { server } = require('../server/index');
const { db } = require('../server/db');
const { createSession } = require('../server/auth');
let origin;
let tokens;

async function request(route, { user = 1, method = 'GET', body } = {}) {
  const headers = {};
  if (user) headers.Authorization = `Bearer ${tokens[user]}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${origin}/api${route}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

function listing(id = 1, owner = 2, status = 'active') {
  db.prepare(`INSERT INTO listings
    (id, user_id, title, search_text, price, category, city, status)
    VALUES (?, ?, ?, ?, 15000, 'Electronics', 'Almaty', ?)`)
    .run(id, owner, `Laptop ${id}`, `laptop ${id}`, status);
}

async function open(listingId = 1, user = 1) {
  const result = await request('/conversations', { user, method: 'POST', body: { listing_id: listingId } });
  assert.ok([200, 201].includes(result.status), JSON.stringify(result));
  return result.data.conversation;
}

async function send(id, body, user = 1, clientId = randomUUID()) {
  return request(`/conversations/${id}/messages`, {
    user, method: 'POST', body: { body, client_id: clientId },
  });
}

async function read(id, messageId, user) {
  return request(`/conversations/${id}/read`, {
    user, method: 'POST', body: { message_id: messageId },
  });
}

before(async () => {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(() => {
  db.exec('DELETE FROM users;');
  tokens = {};
  const insert = db.prepare('INSERT INTO users (id, name, email, password_hash) VALUES (?, ?, ?, ?)');
  for (let id = 1; id <= 4; id++) {
    insert.run(id, `Student ${id}`, `student${id}@example.test`, 'unused');
    tokens[id] = createSession(id);
  }
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test('conversation creation is unique per buyer and listing and has participant-specific summaries', async () => {
  listing();
  db.prepare('INSERT INTO images (listing_id, url, position) VALUES (1, ?, 0)').run('/uploads/laptop.jpg');
  const created = await request('/conversations', { method: 'POST', body: { listing_id: 1 } });
  assert.equal(created.status, 201);
  const conversation = created.data.conversation;
  assert.equal(conversation.listing_id, 1);
  assert.equal(conversation.listing_title, 'Laptop 1');
  assert.equal(conversation.listing_price, 15000);
  assert.equal(conversation.listing_cover, '/uploads/laptop.jpg');
  assert.equal(conversation.listing_status, 'active');
  assert.equal(conversation.other_user.id, 2);
  assert.equal(conversation.last_message, null);
  assert.equal(conversation.unread_count, 0);
  const repeated = await request('/conversations', { method: 'POST', body: { listing_id: 1 } });
  assert.equal(repeated.status, 200);
  assert.equal(repeated.data.conversation.id, conversation.id);
  const seller = await request(`/conversations/${conversation.id}`, { user: 2 });
  assert.equal(seller.status, 200);
  assert.equal(seller.data.conversation.other_user.id, 1);
  assert.equal((await request('/conversations')).data.items.length, 1);
  assert.equal((await request('/conversations', { user: 2 })).data.items.length, 1);
  const otherBuyer = await open(1, 4);
  assert.notEqual(otherBuyer.id, conversation.id);
  listing(2);
  assert.notEqual((await open(2)).id, conversation.id);
});

test('all chat endpoints require a valid login', async () => {
  listing();
  const conversation = await open();
  const routes = [
    ['/conversations', 'GET'],
    ['/conversations', 'POST', { listing_id: 1 }],
    [`/conversations/${conversation.id}`, 'GET'],
    [`/conversations/${conversation.id}/messages`, 'GET'],
    [`/conversations/${conversation.id}/messages`, 'POST', { body: 'Hello', client_id: randomUUID() }],
    [`/conversations/${conversation.id}/read`, 'POST', { message_id: 0 }],
  ];
  for (const [route, method, body] of routes) {
    assert.equal((await request(route, { user: null, method, body })).status, 401, `${method} ${route}`);
  }
  tokens[3] = 'invalid-session';
  assert.equal((await request('/conversations', { user: 3 })).status, 401);
});

test('third parties cannot read, send to, or mark another conversation as read', async () => {
  listing();
  const conversation = await open();
  const sent = await send(conversation.id, 'Private message');
  assert.ok([200, 201].includes(sent.status));
  const routes = [
    [`/conversations/${conversation.id}`, 'GET'],
    [`/conversations/${conversation.id}/messages`, 'GET'],
    [`/conversations/${conversation.id}/messages`, 'POST', { body: 'Intrusion', client_id: randomUUID() }],
    [`/conversations/${conversation.id}/read`, 'POST', { message_id: sent.data.message.id }],
  ];
  for (const [route, method, body] of routes) {
    const denied = await request(route, { user: 3, method, body });
    assert.ok([403, 404].includes(denied.status), `${method} ${route}: ${JSON.stringify(denied)}`);
  }
  assert.deepEqual((await request('/conversations', { user: 3 })).data.items, []);
  assert.equal((await request('/conversations', { user: 2 })).data.unread_count, 1);
  assert.equal((await request(`/conversations/${conversation.id}/messages`)).data.items.length, 1);
});

test('opening a chat rejects self-contact, unavailable listings, and malformed listing IDs', async () => {
  listing(1, 1);
  listing(2, 2, 'sold');
  listing(3, 2, 'reserved');
  for (const [listingId, status] of [[1, 403], [2, 404], [3, 404], [999, 404]]) {
    assert.equal((await request('/conversations', { method: 'POST', body: { listing_id: listingId } })).status, status);
  }
  for (const body of [null, {}, { listing_id: -1 }, { listing_id: 1.5 }, { listing_id: [1] }, { listing_id: '1 OR 1=1' }]) {
    const result = await request('/conversations', { method: 'POST', body });
    assert.ok([400, 404].includes(result.status), JSON.stringify(result));
  }
  assert.deepEqual((await request('/conversations')).data.items, []);
});

test('reserved listings hide contact details while existing conversations remain usable', async () => {
  listing();
  db.prepare("UPDATE users SET phone = '+77011234567' WHERE id = 2").run();
  const conversation = await open();
  const reserved = await request('/listings/1/status', { user: 2, method: 'PATCH', body: { status: 'reserved' } });
  assert.equal(reserved.status, 200);
  assert.equal(reserved.data.seller.phone, '+77011234567');
  const visible = await request('/listings/1');
  assert.equal(visible.status, 200);
  assert.equal(visible.data.status, 'reserved');
  assert.equal(visible.data.seller.phone, '');
  assert.equal((await request('/conversations', { user: 3, method: 'POST', body: { listing_id: 1 } })).status, 404);
  assert.equal((await request(`/conversations/${conversation.id}`)).data.conversation.listing_status, 'reserved');
  assert.equal((await send(conversation.id, 'Can we confirm the pickup?')).status, 201);
  assert.equal((await request(`/conversations/${conversation.id}/messages`, { user: 2 })).data.items.length, 1);
});

test('messages are trimmed, preserve plain text, and cannot forge the sender', async () => {
  listing();
  const conversation = await open();
  const body = "Привет! <script>alert('x')</script>\nIs it available?";
  const sent = await request(`/conversations/${conversation.id}/messages`, {
    method: 'POST', body: { body: `  ${body}  `, client_id: randomUUID(), sender_id: 2 },
  });
  assert.ok([200, 201].includes(sent.status));
  assert.equal(sent.data.message.body, body);
  assert.equal(sent.data.message.sender_id, 1);
  assert.equal(sent.data.message.conversation_id, conversation.id);
  assert.equal(typeof sent.data.message.created_at, 'string');
  const loaded = await request(`/conversations/${conversation.id}/messages`, { user: 2 });
  assert.deepEqual(loaded.data.items, [sent.data.message]);
  assert.equal(loaded.data.has_more, false);
  const summary = (await request('/conversations', { user: 2 })).data.items[0];
  assert.equal(summary.last_message.body, body);
  assert.equal(summary.last_message.sender_id, 1);
});

test('message validation rejects empty, oversized and non-string text and invalid retry keys', async () => {
  listing();
  const conversation = await open();
  const invalid = [
    null, {}, { body: 'Hello' },
    ...['', ' \n\t ', 'x'.repeat(2001), 'null\0character', 42, {}, null].map((body) => ({ body, client_id: randomUUID() })),
    ...['short', 'x'.repeat(81), '<invalid>', null].map((client_id) => ({ body: 'Hello', client_id })),
  ];
  for (const body of invalid) {
    const result = await request(`/conversations/${conversation.id}/messages`, { method: 'POST', body });
    assert.equal(result.status, 400, JSON.stringify(body));
  }
  const maximum = await send(conversation.id, 'x'.repeat(2000));
  assert.ok([200, 201].includes(maximum.status));
  assert.equal(maximum.data.message.body.length, 2000);
  assert.equal((await request(`/conversations/${conversation.id}/messages`)).data.items.length, 1);
});

test('retrying an acknowledged send is idempotent and conflicting reuse is rejected', async () => {
  listing();
  const conversation = await open();
  const clientId = randomUUID();
  const first = await send(conversation.id, 'Hello', 1, clientId);
  const retry = await send(conversation.id, 'Hello', 1, clientId);
  assert.ok([200, 201].includes(first.status));
  assert.equal(retry.status, 200);
  assert.deepEqual(retry.data.message, first.data.message);
  assert.equal((await send(conversation.id, 'Changed content', 1, clientId)).status, 409);
  assert.equal((await request(`/conversations/${conversation.id}/messages`)).data.items.length, 1);
  assert.equal((await request('/conversations', { user: 2 })).data.unread_count, 1);
  // Different participants may independently generate the same retry key.
  const reply = await send(conversation.id, 'Reply', 2, clientId);
  assert.ok([200, 201].includes(reply.status));
  assert.notEqual(reply.data.message.id, first.data.message.id);
});

test('unread counts belong to each recipient and reads never move backwards', async () => {
  listing();
  const conversation = await open();
  const first = (await send(conversation.id, 'First')).data.message;
  const second = (await send(conversation.id, 'Second')).data.message;
  assert.equal((await request('/conversations')).data.unread_count, 0);
  assert.equal((await request('/conversations', { user: 2 })).data.unread_count, 2);
  // Loading or polling a conversation alone does not read messages.
  await request(`/conversations/${conversation.id}/messages`, { user: 2 });
  assert.equal((await request(`/conversations/${conversation.id}`, { user: 2 })).data.conversation.unread_count, 2);
  assert.equal((await read(conversation.id, first.id, 2)).status, 200);
  assert.equal((await request('/conversations', { user: 2 })).data.unread_count, 1);
  assert.equal((await read(conversation.id, second.id, 2)).status, 200);
  assert.equal((await read(conversation.id, first.id, 2)).status, 200);
  assert.equal((await request('/conversations', { user: 2 })).data.unread_count, 0);
  const reply = (await send(conversation.id, 'Seller reply', 2)).data.message;
  assert.equal((await request('/conversations')).data.unread_count, 1);
  assert.equal((await request('/conversations', { user: 2 })).data.unread_count, 0);
  assert.equal((await read(conversation.id, reply.id, 1)).status, 200);
  assert.equal((await request('/conversations')).data.unread_count, 0);
});

test('read cursors cannot reference another conversation or malformed message IDs', async () => {
  listing();
  listing(2);
  const first = await open();
  const second = await open(2);
  assert.equal((await read(first.id, 0, 2)).status, 200);
  const message = (await send(second.id, 'Other conversation')).data.message;
  const crossRead = await read(first.id, message.id, 2);
  assert.ok([400, 404].includes(crossRead.status));
  for (const messageId of [-1, 1.5, '1 OR 1=1', null, 999999]) {
    const result = await read(first.id, messageId, 2);
    assert.ok([400, 404].includes(result.status), JSON.stringify(result));
  }
  const ownMessage = (await send(first.id, 'Same conversation')).data.message;
  assert.equal((await read(first.id, [ownMessage.id], 2)).status, 400);
  assert.equal((await request('/conversations', { user: 2 })).data.unread_count, 2);
});

test('unread totals add across isolated conversations and newest activity appears first', async () => {
  listing();
  listing(2);
  const first = await open();
  const second = await open(2);
  await send(second.id, 'Earlier activity');
  await send(first.id, 'New activity');
  const latest = (await send(first.id, 'Newest activity')).data.message;
  // Activity can share a timestamp; the last message must break that tie.
  db.prepare('UPDATE conversations SET updated_at = ?').run('2026-01-01 12:00:00.000');
  const list = (await request('/conversations', { user: 2 })).data;
  assert.equal(list.unread_count, 3);
  assert.deepEqual(list.items.map((item) => item.id), [first.id, second.id]);
  assert.equal(list.items[0].last_message.id, latest.id);
  assert.equal((await request('/conversations', { user: 4 })).data.unread_count, 0);
});

test('message history paginates without omissions and incremental polling returns oldest unseen first', async () => {
  listing();
  const conversation = await open();
  const ids = [];
  for (let i = 0; i < 125; i++) {
    const sent = await send(conversation.id, `Message ${i + 1}`);
    assert.ok([200, 201].includes(sent.status), JSON.stringify(sent));
    ids.push(sent.data.message.id);
  }
  const latest = (await request(`/conversations/${conversation.id}/messages`)).data;
  assert.deepEqual(latest.items.map((message) => message.id), ids.slice(-50));
  assert.equal(latest.has_more, true);
  const previous = (await request(`/conversations/${conversation.id}/messages?before=${latest.items[0].id}`)).data;
  assert.deepEqual(previous.items.map((message) => message.id), ids.slice(25, 75));
  assert.equal(previous.has_more, true);
  const oldest = (await request(`/conversations/${conversation.id}/messages?before=${previous.items[0].id}`)).data;
  assert.deepEqual(oldest.items.map((message) => message.id), ids.slice(0, 25));
  assert.equal(oldest.has_more, false);
  const incremental = (await request(`/conversations/${conversation.id}/messages?after=${ids[0]}`)).data;
  assert.deepEqual(incremental.items.map((message) => message.id), ids.slice(1, 101));
  assert.equal(incremental.has_more, true);
  const remaining = (await request(`/conversations/${conversation.id}/messages?after=${incremental.items.at(-1).id}`)).data;
  assert.deepEqual(remaining.items.map((message) => message.id), ids.slice(101));
  assert.equal(remaining.has_more, false);
  const empty = (await request(`/conversations/${conversation.id}/messages?after=${ids.at(-1)}`)).data;
  assert.deepEqual(empty.items, []);
  assert.equal(empty.has_more, false);
});

test('conversation and pagination IDs are validated before reaching SQL', async () => {
  listing();
  const conversation = await open();
  for (const id of ['abc', '-1', '1.5', '9007199254740992']) {
    const result = await request(`/conversations/${id}/messages`);
    assert.ok([400, 404].includes(result.status), JSON.stringify(result));
  }
  for (const query of ['before=-1', 'after=abc', 'before=1.5', 'after=9007199254740992', 'before=1&after=2']) {
    assert.equal((await request(`/conversations/${conversation.id}/messages?${query}`)).status, 400, query);
  }
  assert.equal((await request('/conversations/999999')).status, 404);
});

test('existing conversations remain usable after a listing is sold or deleted', async () => {
  listing();
  const conversation = await open();
  const original = (await send(conversation.id, 'Before sale')).data.message;
  assert.equal((await request('/listings/1/status', { user: 2, method: 'PATCH', body: { status: 'sold' } })).status, 200);
  assert.equal((await request(`/conversations/${conversation.id}`)).data.conversation.listing_status, 'sold');
  assert.ok([200, 201].includes((await send(conversation.id, 'Arranging pickup', 2)).status));
  assert.equal((await request('/conversations', { user: 4, method: 'POST', body: { listing_id: 1 } })).status, 404);
  assert.equal((await request('/listings/1', { user: 2, method: 'DELETE' })).status, 200);
  const retained = (await request(`/conversations/${conversation.id}`)).data.conversation;
  assert.equal(retained.listing_id, null);
  assert.equal(retained.listing_status, 'deleted');
  assert.equal(retained.listing_title, 'Laptop 1');
  assert.equal(retained.listing_price, 15000);
  assert.ok([200, 201].includes((await send(conversation.id, 'Thanks!', 1)).status));
  const history = (await request(`/conversations/${conversation.id}/messages`, { user: 2 })).data.items;
  assert.equal(history.length, 3);
  assert.equal(history[0].id, original.id);
  assert.equal((await request('/conversations', { user: 2 })).data.items.length, 1);
});

test('messages and read progress are committed to SQLite and survive a new connection', async () => {
  listing();
  const conversation = await open();
  const message = (await send(conversation.id, 'Keep this message')).data.message;
  assert.equal((await read(conversation.id, message.id, 2)).status, 200);
  const reopened = new DatabaseSync(path.join(directory, 'sdusell.db'), { readOnly: true });
  try {
    const stored = reopened.prepare('SELECT body, sender_id FROM messages WHERE id = ?').get(message.id);
    assert.equal(stored.body, 'Keep this message');
    assert.equal(stored.sender_id, 1);
    assert.equal(reopened.prepare('SELECT seller_read_id FROM conversations WHERE id = ?').get(conversation.id).seller_read_id, message.id);
  } finally {
    reopened.close();
  }
});
