const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

// Every test uses a throwaway database, never the developer's accounts or listings.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sdusell-reviews-test-'));
process.env.SDUSELL_DATA = directory;
const { server } = require('../server/index');
const { db } = require('../server/db');
const { createSession } = require('../server/auth');
let origin;
let tokens;

async function request(route, { user = 1, method = 'GET', body, token } = {}) {
  const headers = {};
  if (token || user) headers.Authorization = `Bearer ${token || tokens[user]}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${origin}/api${route}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

function listing(id = 1, owner = 2, status = 'active') {
  db.prepare(`INSERT INTO listings (id, user_id, title, search_text, price, category, city, status)
    VALUES (?, ?, ?, ?, 15000, 'Electronics', 'Almaty', ?)`)
    .run(id, owner, `Laptop ${id}`, `laptop ${id}`, status);
}

async function open(listingId = 1, buyer = 1) {
  const result = await request('/conversations', { user: buyer, method: 'POST', body: { listing_id: listingId } });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data.conversation;
}

async function message(id, user, body = 'Can we arrange the pickup?') {
  const result = await request(`/conversations/${id}/messages`, {
    user, method: 'POST', body: { body, client_id: randomUUID() },
  });
  assert.equal(result.status, 201, JSON.stringify(result.data));
}

async function discussed(listingId = 1, buyer = 1) {
  const conversation = await open(listingId, buyer);
  await message(conversation.id, buyer);
  await message(conversation.id, 2, 'Yes, we can meet on campus.');
  return conversation;
}

const complete = (id, user = 2) => request(`/conversations/${id}/complete`, { user, method: 'POST' });
const review = (id, body = { rating: 5, body: 'Friendly seller, the item matched the description.' }, user = 1) =>
  request(`/conversations/${id}/review`, { user, method: 'POST', body });
const detail = async (id, user = 1) => (await request(`/conversations/${id}`, { user })).data.conversation;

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
  const insert = db.prepare('INSERT INTO users (id, name, email, phone, password_hash) VALUES (?, ?, ?, ?, ?)');
  for (let id = 1; id <= 4; id++) {
    insert.run(id, `Student ${id}`, `student${id}@example.test`, `+7701123456${id}`, 'unused-private-hash');
    tokens[id] = createSession(id);
  }
});

after(async () => {
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test('a registered buyer and signed-in seller can complete a sale and publish one review', async () => {
  const register = async (name, email) => {
    const result = await request('/auth/register', {
      user: null, method: 'POST', body: { name, email, password: 'review-test-password', city: 'Almaty' },
    });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    tokens[result.data.user.id] = result.data.token;
    return result.data.user.id;
  };
  const buyer = await register('Review buyer', 'review-buyer@example.test');
  const seller = await register('Review seller', 'review-seller@example.test');
  const login = await request('/auth/login', {
    user: null, method: 'POST', body: { email: 'review-seller@example.test', password: 'review-test-password' },
  });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.id, seller);
  tokens[seller] = login.data.token;
  const created = await request('/listings', {
    user: seller, method: 'POST', body: {
      title: 'Textbook for a completed sale', description: 'Clean pages.', price: 9000,
      category: 'Books & Study', city: 'Almaty', condition: 'used', images: [],
    },
  });
  assert.equal(created.status, 201);
  const conversation = await open(created.data.id, buyer);
  await message(conversation.id, buyer);
  await message(conversation.id, seller, 'Thanks, pickup is confirmed.');
  assert.equal((await complete(conversation.id, seller)).status, 201);
  const soldListing = await request(`/listings/${created.data.id}`, { user: seller });
  assert.equal(soldListing.data.sale_completed, true);
  assert.equal(soldListing.data.status, 'sold');
  const ownListings = await request('/listings?mine=1', { user: seller });
  assert.equal(ownListings.data.items.find(item => item.id === created.data.id).sale_completed, true);
  const published = await review(conversation.id, { rating: 5, body: 'The textbook was exactly as described.' }, buyer);
  assert.equal(published.status, 201);
  const publicReviews = await request(`/users/${seller}/reviews`, { user: null });
  assert.equal(publicReviews.status, 200);
  assert.equal(publicReviews.data.summary.average_rating, 5);
  assert.equal(publicReviews.data.summary.count, 1);
  assert.equal(publicReviews.data.items[0].reviewer.id, buyer);
  assert.equal(publicReviews.data.items[0].listing_title, created.data.title);
});

test('only the seller confirms a sale and only its actual buyer can review it', async () => {
  listing();
  const conversation = await discussed();
  assert.equal((await complete(conversation.id, null)).status, 401);
  assert.equal((await review(conversation.id, undefined, null)).status, 401);
  assert.equal((await complete(conversation.id, 1)).status, 403);
  assert.equal((await complete(conversation.id, 3)).status, 404);
  assert.equal((await review(conversation.id, undefined, 3)).status, 404);
  assert.equal((await review(conversation.id, undefined, 2)).status, 403);
  assert.equal((await complete(conversation.id)).status, 201);
  assert.equal((await review(conversation.id, undefined, 2)).status, 403);
  assert.equal((await review(conversation.id, undefined, 4)).status, 404);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 0);
  assert.equal((await review(conversation.id)).status, 201);
  const stored = db.prepare('SELECT buyer_id, seller_id FROM completed_sales WHERE conversation_id = ?').get(conversation.id);
  assert.equal(stored.buyer_id, 1);
  assert.equal(stored.seller_id, 2);
});

test('a conversation or manual sold status is not enough to earn review eligibility', async () => {
  listing();
  const conversation = await open();
  assert.equal((await detail(conversation.id, 2)).can_complete_sale, false);
  assert.equal((await detail(conversation.id, 2)).sale_unavailable_reason, 'messages_required');
  assert.equal((await complete(conversation.id)).status, 409);
  await message(conversation.id, 1);
  assert.equal((await complete(conversation.id)).status, 409);
  await message(conversation.id, 2);
  assert.equal((await detail(conversation.id, 2)).can_complete_sale, true);
  assert.equal((await review(conversation.id)).status, 409);
  assert.equal((await request('/listings/1/status', { user: 2, method: 'PATCH', body: { status: 'sold' } })).status, 200);
  assert.equal((await detail(conversation.id)).can_review, false);
  assert.equal((await review(conversation.id)).status, 409);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM completed_sales').get().n, 0);
  assert.equal((await complete(conversation.id)).status, 201);
  const buyer = await detail(conversation.id);
  assert.equal(buyer.role, 'buyer');
  assert.equal(buyer.seller_id, 2);
  assert.equal(buyer.can_review, true);
  assert.equal(buyer.sale.review, null);
  const seller = await detail(conversation.id, 2);
  assert.equal(seller.role, 'seller');
  assert.equal(seller.can_review, false);
  assert.equal(seller.can_complete_sale, false);
});

test('one listing has one confirmed buyer even when two completions arrive together', async () => {
  listing();
  const first = await discussed(1, 1);
  const second = await discussed(1, 4);
  const results = await Promise.all([complete(first.id), complete(second.id)]);
  assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
  const winner = results[0].status === 201 ? first : second;
  const loser = results[0].status === 201 ? second : first;
  const winnerBuyer = winner.id === first.id ? 1 : 4;
  const loserBuyer = winnerBuyer === 1 ? 4 : 1;
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM completed_sales').get().n, 1);
  assert.equal(db.prepare('SELECT status FROM listings WHERE id = 1').get().status, 'sold');
  const repeated = await complete(winner.id);
  assert.equal(repeated.status, 200);
  assert.equal(repeated.data.conversation.sale.id, (await detail(winner.id, winnerBuyer)).sale.id);
  assert.equal((await detail(loser.id, 2)).sale_unavailable_reason, 'completed_elsewhere');
  assert.equal((await detail(loser.id, loserBuyer)).can_review, false);
  assert.equal((await review(loser.id, undefined, loserBuyer)).status, 409);
  assert.equal((await review(winner.id, undefined, winnerBuyer)).status, 201);
  for (const status of ['active', 'reserved']) {
    assert.equal((await request('/listings/1/status', { user: 2, method: 'PATCH', body: { status } })).status, 409);
  }
  assert.equal(db.prepare('SELECT status FROM listings WHERE id = 1').get().status, 'sold');
});

test('review submission is safe to retry and conflicting repeats cannot change a rating', async () => {
  listing();
  const conversation = await discussed();
  assert.equal((await complete(conversation.id)).status, 201);
  const body = { rating: 4, body: '  Good seller, pickup was on time.  ', seller_id: 3, buyer_id: 4 };
  const submitted = await Promise.all([review(conversation.id, body), review(conversation.id, body)]);
  assert.deepEqual(submitted.map(result => result.status).sort(), [200, 201]);
  assert.equal(submitted[0].data.review.id, submitted[1].data.review.id);
  assert.equal(submitted[0].data.review.body, body.body.trim());
  assert.equal((await review(conversation.id, { rating: 1, body: body.body })).status, 409);
  assert.equal((await review(conversation.id, { rating: 4, body: 'A different review cannot replace this one.' })).status, 409);
  const buyer = await detail(conversation.id);
  assert.equal(buyer.can_review, false);
  assert.equal(buyer.sale.review.rating, 4);
  assert.equal((await detail(conversation.id, 2)).sale.review.id, buyer.sale.review.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 1);
  assert.equal((await request('/users/2/reviews', { user: null })).data.summary.count, 1);
  assert.equal((await request('/users/3/reviews', { user: null })).data.summary.count, 0);
});

test('ratings and text are validated without coercion, truncation or empty reviews', async () => {
  listing();
  const conversation = await discussed();
  await complete(conversation.id);
  const validText = 'An honest review of this seller.';
  const invalid = [
    null, [], {}, { rating: 5 }, { rating: 5, body: null }, { rating: 5, body: 123 },
    { rating: 5, body: '' }, { rating: 5, body: ' '.repeat(30) }, { rating: 5, body: 'Too short' },
    { rating: 5, body: 'x'.repeat(1001) }, { rating: 5, body: 'Invalid\0text' }, { rating: 5, body: '👍'.repeat(5) },
    ...[0, 6, 2.5, '5', null, true, [], {}].map(rating => ({ rating, body: validText })),
  ];
  for (const body of invalid) {
    const result = await review(conversation.id, body);
    assert.equal(result.status, 400, JSON.stringify(body));
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reviews').get().n, 0);
  const text = '<script>alert("plain text")</script>\nПродавец всё объяснил.';
  const accepted = await review(conversation.id, { rating: 1, body: text });
  assert.equal(accepted.status, 201);
  assert.equal(accepted.data.review.body, text);
  assert.equal((await request('/users/2/reviews', { user: null })).data.items[0].body, text);
});

test('a listing removed before confirmation cannot be used to invent a completed sale', async () => {
  listing();
  const conversation = await discussed();
  assert.equal((await request('/listings/1', { user: 2, method: 'DELETE' })).status, 200);
  const seller = await detail(conversation.id, 2);
  assert.equal(seller.sale_unavailable_reason, 'listing_removed');
  assert.equal(seller.can_complete_sale, false);
  assert.equal((await complete(conversation.id)).status, 409);
  assert.equal((await review(conversation.id)).status, 409);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM completed_sales').get().n, 0);
});

test('confirmed sales and review eligibility survive deletion of the original listing', async () => {
  listing();
  const conversation = await discussed();
  await complete(conversation.id);
  assert.equal((await request('/listings/1', { user: 2, method: 'DELETE' })).status, 200);
  const buyer = await detail(conversation.id);
  assert.equal(buyer.listing_id, null);
  assert.equal(buyer.can_review, true);
  assert.equal((await review(conversation.id)).status, 201);
  const publicReviews = await request('/users/2/reviews', { user: null });
  assert.equal(publicReviews.status, 200);
  assert.equal(publicReviews.data.items[0].listing_title, 'Laptop 1');
  assert.equal(publicReviews.data.summary.count, 1);
  const reopened = new DatabaseSync(path.join(directory, 'sdusell.db'), { readOnly: true });
  try {
    const stored = reopened.prepare(`SELECT s.buyer_id, s.seller_id, s.listing_id, s.listing_title, r.rating, r.body
      FROM completed_sales s JOIN reviews r ON r.sale_id = s.id WHERE s.conversation_id = ?`).get(conversation.id);
    assert.equal(stored.listing_id, null);
    assert.equal(stored.listing_title, 'Laptop 1');
    assert.equal(stored.buyer_id, 1);
    assert.equal(stored.seller_id, 2);
    assert.equal(stored.rating, 5);
    assert.match(stored.body, /Friendly seller/);
  } finally { reopened.close(); }
});

test('seller reputation is public, paginated, newest first and excludes private account data', async () => {
  const ids = [];
  for (let index = 1; index <= 12; index++) {
    listing(index);
    const chat = db.prepare(`INSERT INTO conversations (listing_id, buyer_id, seller_id, listing_title, listing_price)
      VALUES (?, 1, 2, ?, 15000)`).run(index, `Laptop ${index}`);
    const sale = db.prepare(`INSERT INTO completed_sales (conversation_id, listing_id, buyer_id, seller_id, listing_title)
      VALUES (?, ?, 1, 2, ?)`).run(Number(chat.lastInsertRowid), index, `Laptop ${index}`);
    const item = db.prepare(`INSERT INTO reviews (sale_id, rating, body, created_at)
      VALUES (?, ?, ?, '2026-12-01 12:00:00')`).run(Number(sale.lastInsertRowid), index <= 3 ? 5 : 4, `Review of completed sale ${index}.`);
    ids.push(Number(item.lastInsertRowid));
  }
  const first = await request('/users/2/reviews', { user: null });
  assert.equal(first.status, 200);
  assert.equal(first.data.page, 1);
  assert.equal(first.data.has_more, true);
  assert.equal(first.data.summary.count, 12);
  assert.equal(first.data.summary.average_rating, 4.3);
  assert.deepEqual(first.data.summary.rating_counts, { 1: 0, 2: 0, 3: 0, 4: 9, 5: 3 });
  assert.deepEqual(first.data.items.map(item => item.id), ids.slice().reverse().slice(0, 10));
  const second = await request('/users/2/reviews?page=2', { user: null });
  assert.equal(second.status, 200);
  assert.equal(second.data.has_more, false);
  assert.deepEqual(second.data.items.map(item => item.id), ids.slice(0, 2).reverse());
  assert.deepEqual(second.data.summary, first.data.summary);
  const empty = await request('/users/2/reviews?page=3', { user: null });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.data.items, []);
  assert.equal(empty.data.has_more, false);
  assert.deepEqual(Object.keys(first.data.seller).sort(), ['avatar_url', 'city', 'created_at', 'id', 'name']);
  assert.deepEqual(Object.keys(first.data.items[0].reviewer).sort(), ['avatar_url', 'id', 'name']);
  assert.doesNotMatch(JSON.stringify(first.data), /@example\.test|password_hash|unused-private-hash|7701123456|expires_at|"token"/);
  listing(13);
  const listingPage = await request('/listings/13', { user: null });
  assert.equal(listingPage.status, 200);
  assert.equal(listingPage.data.seller.average_rating, 4.3);
  assert.equal(listingPage.data.seller.review_count, 12);
  assert.equal((await request('/users/3/reviews', { user: null })).data.summary.count, 0);
});

test('empty reputation and malformed identifiers have explicit finite responses', async () => {
  const empty = await request('/users/2/reviews', { user: null });
  assert.equal(empty.status, 200);
  assert.equal(empty.data.summary.average_rating, null);
  assert.equal(empty.data.summary.count, 0);
  assert.deepEqual(empty.data.summary.rating_counts, { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 });
  assert.deepEqual(empty.data.items, []);
  assert.equal(empty.data.has_more, false);
  assert.equal((await request('/users/999999/reviews', { user: null })).status, 404);
  for (const value of ['0', '-1', '1.5', 'abc', '1e2', '9007199254740992']) {
    assert.equal((await request(`/users/2/reviews?page=${value}`, { user: null })).status, 400, value);
    assert.ok([400, 404].includes((await request(`/users/${value}/reviews`, { user: null })).status), value);
    assert.ok([400, 404].includes((await complete(value)).status), value);
    assert.ok([400, 404].includes((await review(value)).status), value);
  }
});
