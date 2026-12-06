// SduSell backend: zero-dependency Node HTTP server + SQLite.
// Serves the REST API under /api and the built React frontend from /dist (run `npm run build`).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, DATA_DIR, CATEGORIES, CITIES, LISTING_TYPES } = require('./db');
const auth = require('./auth');
const aiAgent = require('./aiAgent');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, '..', 'dist');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const MAX_BODY = 14 * 1024 * 1024;        // 14 MB request body
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;  // per image after decoding
const MAX_IMAGES = 8;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// ---------- helpers ----------
function send(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new HttpError(413, 'Request body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new HttpError(400, 'Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function bearer(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}

function requireUser(req) {
  const user = auth.getUserFromToken(bearer(req));
  if (!user) throw new HttpError(401, 'Please log in');
  return user;
}

// Simple in-memory rate limiter for login/register
const hits = new Map();
function rateLimit(req, limit = 10, windowMs = 60_000) {
  const ip = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  hits.set(ip, arr);
  if (arr.length > limit) throw new HttpError(429, 'Too many attempts, try again in a minute');
}

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function cleanPhone(v) {
  const s = str(v, 30);
  if (!s) return '';
  const digits = s.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) throw new HttpError(400, 'Phone number looks invalid');
  return (s.startsWith('+') ? '+' : '') + digits;
}

// ---------- images ----------
function saveDataUrl(dataUrl) {
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!m) throw new HttpError(400, 'Images must be PNG, JPEG or WebP');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > MAX_IMAGE_BYTES) throw new HttpError(413, 'An image is larger than 3 MB');
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
  const name = `${crypto.randomBytes(12).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, name), buf);
  return `/uploads/${name}`;
}

function resolveImages(list) {
  if (!Array.isArray(list)) return [];
  if (list.length > MAX_IMAGES) throw new HttpError(400, `At most ${MAX_IMAGES} photos`);
  return list.map((item) => {
    if (typeof item !== 'string') throw new HttpError(400, 'Bad image');
    if (item.startsWith('data:')) return saveDataUrl(item);
    if (/^\/uploads\/[a-f0-9]{24}\.(png|jpg|webp)$/.test(item)) return item; // keep existing
    throw new HttpError(400, 'Bad image reference');
  });
}

function deleteUploadFiles(urls) {
  for (const u of urls) {
    const name = path.basename(u);
    // A conversation keeps its item thumbnail even after the listing is removed.
    if (db.prepare('SELECT 1 FROM conversations WHERE listing_cover = ? LIMIT 1').get(u)) continue;
    if (/^[a-f0-9]{24}\.(png|jpg|webp)$/.test(name)) fs.rm(path.join(UPLOAD_DIR, name), { force: true }, () => {});
  }
}

// ---------- listings ----------
function validateListing(b, existing = null) {
  const title = str(b.title, 100);
  const description = str(b.description, 4000);
  const price = Number(b.price);
  const category = str(b.category, 50);
  const city = str(b.city, 50);
  const condition = b.condition === 'new' ? 'new' : 'used';
  const listingType = b.listing_type === undefined ? (existing?.listing_type || 'sell') : str(b.listing_type, 20);
  const subject = category === 'Books & Study'
    ? (b.subject === undefined && existing ? existing.subject : str(b.subject, 100)) || null
    : null;
  const course = category === 'Books & Study'
    ? (b.course === undefined && existing ? existing.course : str(b.course, 80)) || null
    : null;
  if (title.length < 3) throw new HttpError(400, 'Title must be at least 3 characters');
  if (!Number.isInteger(price) || price < 0 || price > 10_000_000_000) throw new HttpError(400, 'Price must be a whole number in tenge');
  if (!CATEGORIES.includes(category)) throw new HttpError(400, 'Unknown category');
  if (!CITIES.includes(city)) throw new HttpError(400, 'Unknown city');
  if (!LISTING_TYPES.includes(listingType)) throw new HttpError(400, 'Unknown listing type');
  if (listingType === 'free' && price !== 0) throw new HttpError(400, 'Free listings must have a price of 0');
  return { title, description, price, category, city, condition, listingType, subject, course, negotiable: b.negotiable ? 1 : 0 };
}

const LISTING_SELECT = `
  SELECT l.id, l.title, l.description, l.price, l.category, l.city, l.condition, l.listing_type, l.subject, l.course, l.negotiable,
         l.status, l.views, l.created_at, l.user_id,
         u.name AS seller_name,
         (SELECT url FROM images WHERE listing_id = l.id ORDER BY position LIMIT 1) AS cover,
         EXISTS(SELECT 1 FROM favorites f WHERE f.listing_id = l.id AND f.user_id = ?) AS favorited,
         EXISTS(SELECT 1 FROM completed_sales sale WHERE sale.listing_id = l.id) AS sale_completed
  FROM listings l JOIN users u ON u.id = l.user_id`;

function shape(row) {
  return { ...row, negotiable: !!row.negotiable, favorited: !!row.favorited, sale_completed: !!row.sale_completed };
}

function listListings(url, viewer) {
  const p = url.searchParams;
  const where = [];
  const params = [viewer ? viewer.id : 0];

  if (p.get('mine') === '1') {
    if (!viewer) throw new HttpError(401, 'Please log in');
    where.push('l.user_id = ?'); params.push(viewer.id);
  } else {
    where.push("l.status IN ('active', 'reserved')");
    if (p.get('seller')) { where.push('l.user_id = ?'); params.push(Number(p.get('seller')) || 0); }
  }
  if (p.get('favorites') === '1') {
    if (!viewer) throw new HttpError(401, 'Please log in');
    where.push('EXISTS(SELECT 1 FROM favorites f2 WHERE f2.listing_id = l.id AND f2.user_id = ?)');
    params.push(viewer.id);
  }
  const q = (p.get('q') || '').trim().toLowerCase().slice(0, 100);
  if (q) {
    for (const word of q.split(/\s+/).slice(0, 6)) {
      where.push("l.search_text LIKE ? ESCAPE '\\'");
      params.push(`%${word.replace(/[\\%_]/g, '\\$&')}%`);
    }
  }
  const categories = [...new Set([...(p.get('categories') || '').split(',').filter(Boolean), ...(p.get('category') ? [p.get('category')] : [])])];
  if (categories.some((category) => !CATEGORIES.includes(category))) throw new HttpError(400, 'Unknown category');
  if (categories.length === 1) { where.push('l.category = ?'); params.push(categories[0]); }
  else if (categories.length > 1) { where.push(`l.category IN (${categories.map(() => '?').join(',')})`); params.push(...categories); }
  if (p.get('type')) {
    if (!LISTING_TYPES.includes(p.get('type'))) throw new HttpError(400, 'Unknown listing type');
    where.push('l.listing_type = ?'); params.push(p.get('type'));
  }
  if (p.get('subject')) {
    const bookQuery = str(p.get('subject'), 100);
    // search_text is lowercased in JavaScript, so this also works for Cyrillic/Kazakh.
    const pattern = `%${bookQuery.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
    where.push("l.search_text LIKE ? ESCAPE '\\'");
    params.push(pattern);
  }
  if (p.get('course')) { where.push('l.course = ?'); params.push(str(p.get('course'), 80)); }
  if (p.get('city')) { where.push('l.city = ?'); params.push(p.get('city')); }
  if (p.get('condition') === 'new' || p.get('condition') === 'used') { where.push('l.condition = ?'); params.push(p.get('condition')); }
  if (p.get('min') !== null && p.get('min') !== '' && Number.isFinite(Number(p.get('min')))) { where.push('l.price >= ?'); params.push(Number(p.get('min'))); }
  if (p.get('max') !== null && p.get('max') !== '' && Number.isFinite(Number(p.get('max')))) { where.push('l.price <= ?'); params.push(Number(p.get('max'))); }

  const order = {
    price_asc: 'l.price ASC, l.id DESC',
    price_desc: 'l.price DESC, l.id DESC',
    popular: 'l.views DESC, l.id DESC',
  }[p.get('sort')] || 'l.created_at DESC, l.id DESC';

  const limit = Math.min(Math.max(parseInt(p.get('limit')) || 20, 1), 50);
  const page = Math.max(parseInt(p.get('page')) || 1, 1);
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  // the first "?" belongs to the favorited subquery in LISTING_SELECT; count query doesn't use it
  const total = db.prepare(`SELECT COUNT(*) AS n FROM listings l ${whereSql}`).get(...params.slice(1)).n;
  const rows = db.prepare(`${LISTING_SELECT} ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`)
    .all(...params, limit, (page - 1) * limit);

  return { items: rows.map(shape), total, page, pages: Math.max(Math.ceil(total / limit), 1) };
}

function getListing(id, viewer) {
  const row = db.prepare(`${LISTING_SELECT} WHERE l.id = ?`).get(viewer ? viewer.id : 0, id);
  if (!row) throw new HttpError(404, 'Listing not found');
  const isOwner = viewer && viewer.id === row.user_id;
  if (row.status === 'sold' && !isOwner) throw new HttpError(404, 'Listing not found');
  const images = db.prepare('SELECT url FROM images WHERE listing_id = ? ORDER BY position').all(id).map((i) => i.url);
  const seller = db.prepare('SELECT id, name, phone, avatar_url, city, created_at FROM users WHERE id = ?').get(row.user_id);
  const activeCount = db.prepare("SELECT COUNT(*) AS n FROM listings WHERE user_id = ? AND status = 'active'").get(row.user_id).n;
  const rating = sellerRating(row.user_id);
  return { ...shape(row), images, seller: { ...seller, phone: row.status === 'reserved' && !isOwner ? '' : seller.phone, active_listings: activeCount, average_rating: rating.average_rating, review_count: rating.count } };
}

function discoveryListings(url, viewer) {
  const limit = Math.min(Math.max(parseInt(url.searchParams.get('limit')) || 20, 1), 50);
  const excluded = (url.searchParams.get('exclude') || '').split(',').filter(Boolean).map(Number);
  if (excluded.length > 100 || excluded.some((id) => !Number.isSafeInteger(id) || id < 1)) {
    throw new HttpError(400, 'Exclude must contain at most 100 listing IDs');
  }
  const viewerId = viewer ? viewer.id : 0;
  const where = ["l.status = 'active'", "l.listing_type != 'wanted'"];
  const params = [];
  if (viewer) {
    where.push('l.user_id != ?'); params.push(viewerId);
    where.push('NOT EXISTS (SELECT 1 FROM favorites f WHERE f.user_id = ? AND f.listing_id = l.id)');
    params.push(viewerId);
    where.push("NOT EXISTS (SELECT 1 FROM discovery_reactions r WHERE r.user_id = ? AND r.listing_id = l.id AND r.reaction = 'pass')");
    params.push(viewerId);
  }
  if (excluded.length) {
    where.push(`l.id NOT IN (${excluded.map(() => '?').join(',')})`);
    params.push(...excluded);
  }
  const base = where.join(' AND ');
  const total = db.prepare(`SELECT COUNT(*) AS n FROM listings l WHERE ${base}`).get(...params).n;
  const interests = viewer ? db.prepare(`SELECT l.category, COUNT(*) AS score
    FROM favorites f JOIN listings l ON l.id = f.listing_id
    WHERE f.user_id = ? GROUP BY l.category ORDER BY score DESC, l.category`).all(viewerId) : [];
  const select = (condition, extraParams = [], order = 'l.created_at DESC, l.id DESC') => db.prepare(
    `${LISTING_SELECT} WHERE ${base}${condition} ORDER BY ${order} LIMIT ?`
  ).all(viewerId, ...params, ...extraParams, limit);
  let rows;
  if (!interests.length) {
    rows = select('');
  } else {
    const categories = interests.map((i) => i.category);
    const inCategories = `(${categories.map(() => '?').join(',')})`;
    // Three matching cards followed by one different category keeps discovery varied.
    const preferred = select(` AND l.category IN ${inCategories}`, categories,
      `(SELECT COUNT(*) FROM favorites f JOIN listings saved ON saved.id = f.listing_id WHERE f.user_id = ${viewerId} AND saved.category = l.category) DESC, l.created_at DESC, l.id DESC`);
    const explore = select(` AND l.category NOT IN ${inCategories}`, categories);
    rows = [];
    let pi = 0, ei = 0;
    while (rows.length < limit && (pi < preferred.length || ei < explore.length)) {
      if (ei < explore.length && (rows.length % 4 === 3 || pi >= preferred.length)) rows.push(explore[ei++]);
      else rows.push(preferred[pi++]);
    }
  }
  const scores = new Set(interests.map((i) => i.category));
  return {
    items: rows.map((row) => ({ ...shape(row), reason: scores.has(row.category)
      ? `Because you saved ${row.category}` : interests.length ? 'Explore something different' : 'Fresh on SduSell' })),
    has_more: total > rows.length,
    personalized: interests.length > 0,
  };
}

function insertImages(listingId, urls) {
  const ins = db.prepare('INSERT INTO images (listing_id, url, position) VALUES (?, ?, ?)');
  urls.forEach((u, i) => ins.run(listingId, u, i));
}

function ownedListing(id, user) {
  const row = db.prepare('SELECT * FROM listings WHERE id = ?').get(id);
  if (!row) throw new HttpError(404, 'Listing not found');
  if (row.user_id !== user.id) throw new HttpError(403, 'This is not your listing');
  return row;
}

// ---------- conversations ----------
function positiveId(value, message = 'Conversation not found', status = 404) {
  // Reject fractions, exponents and whitespace rather than silently coercing them.
  if (!['string', 'number'].includes(typeof value) || !/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) {
    throw new HttpError(status, message);
  }
  return Number(value);
}

function participantConversation(id, user) {
  const conversation = db.prepare('SELECT * FROM conversations WHERE id = ? AND (buyer_id = ? OR seller_id = ?)')
    .get(positiveId(id), user.id, user.id);
  if (!conversation) throw new HttpError(404, 'Conversation not found');
  return conversation;
}

function conversationRows(userId, id) {
  const rows = db.prepare(`
    SELECT c.id, c.listing_id, c.buyer_id, c.seller_id, l.id AS existing_listing_id,
      COALESCE(l.title, c.listing_title) AS listing_title,
      COALESCE(l.price, c.listing_price) AS listing_price,
      COALESCE((SELECT url FROM images WHERE listing_id = l.id ORDER BY position LIMIT 1), c.listing_cover) AS listing_cover,
      COALESCE(l.status, 'deleted') AS listing_status,
      other.id AS other_id, other.name AS other_name,
      (SELECT COUNT(*) FROM messages unread
        WHERE unread.conversation_id = c.id AND unread.sender_id != ?
          AND unread.id > CASE WHEN c.buyer_id = ? THEN c.buyer_read_id ELSE c.seller_read_id END) AS unread_count,
      m.id AS message_id, m.body AS message_body, m.sender_id AS message_sender_id, m.created_at AS message_created_at,
      sale.id AS sale_id, sale.completed_at,
      review.id AS review_id, review.rating, review.body AS review_body, review.created_at AS review_created_at,
      EXISTS (SELECT 1 FROM completed_sales other_sale WHERE other_sale.listing_id = c.listing_id AND other_sale.conversation_id != c.id) AS completed_elsewhere,
      (EXISTS (SELECT 1 FROM messages buyer_message WHERE buyer_message.conversation_id = c.id AND buyer_message.sender_id = c.buyer_id)
        AND EXISTS (SELECT 1 FROM messages seller_message WHERE seller_message.conversation_id = c.id AND seller_message.sender_id = c.seller_id)) AS exchanged_messages,
      c.updated_at
    FROM conversations c
    LEFT JOIN listings l ON l.id = c.listing_id
    JOIN users other ON other.id = CASE WHEN c.buyer_id = ? THEN c.seller_id ELSE c.buyer_id END
    LEFT JOIN messages m ON m.id = (SELECT MAX(last.id) FROM messages last WHERE last.conversation_id = c.id)
    LEFT JOIN completed_sales sale ON sale.conversation_id = c.id
    LEFT JOIN reviews review ON review.sale_id = sale.id
    WHERE (c.buyer_id = ? OR c.seller_id = ?) ${id === undefined ? '' : 'AND c.id = ?'}
    ORDER BY c.updated_at DESC, m.id DESC, c.id DESC`).all(userId, userId, userId, userId, userId, ...(id === undefined ? [] : [id]));
  return rows.map((row) => ({
    id: row.id, listing_id: row.listing_id, listing_title: row.listing_title,
    listing_price: row.listing_price, listing_cover: row.listing_cover, listing_status: row.listing_status,
    role: row.buyer_id === userId ? 'buyer' : 'seller', seller_id: row.seller_id,
    sale: row.sale_id === null ? null : {
      id: row.sale_id, completed_at: row.completed_at,
      review: row.review_id === null ? null : { id: row.review_id, rating: row.rating, body: row.review_body, created_at: row.review_created_at },
    },
    can_complete_sale: row.seller_id === userId && row.sale_id === null && row.existing_listing_id !== null && !row.completed_elsewhere && !!row.exchanged_messages,
    can_review: row.buyer_id === userId && row.sale_id !== null && row.review_id === null,
    sale_unavailable_reason: row.sale_id !== null ? null : row.existing_listing_id === null ? 'listing_removed'
      : row.completed_elsewhere ? 'completed_elsewhere' : !row.exchanged_messages ? 'messages_required' : null,
    other_user: { id: row.other_id, name: row.other_name }, unread_count: row.unread_count,
    last_message: row.message_id === null ? null : {
      id: row.message_id, body: row.message_body, sender_id: row.message_sender_id, created_at: row.message_created_at,
    }, updated_at: row.updated_at,
  }));
}

const MESSAGE_COLUMNS = 'id, conversation_id, sender_id, body, client_id, created_at';

// ---------- seller reputation ----------
function sellerRating(sellerId) {
  return db.prepare(`SELECT COUNT(*) AS count, ROUND(AVG(r.rating), 1) AS average_rating
    FROM reviews r JOIN completed_sales sale ON sale.id = r.sale_id WHERE sale.seller_id = ?`).get(sellerId);
}

function sellerReviews(id, url) {
  const sellerId = positiveId(id, 'Seller not found');
  const seller = db.prepare('SELECT id, name, avatar_url, city, created_at FROM users WHERE id = ?').get(sellerId);
  if (!seller) throw new HttpError(404, 'Seller not found');
  const page = url.searchParams.has('page') ? positiveId(url.searchParams.get('page'), 'Invalid review page', 400) : 1;
  if (page > Math.floor(Number.MAX_SAFE_INTEGER / 10)) throw new HttpError(400, 'Invalid review page');
  const summary = { ...sellerRating(sellerId), rating_counts: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } };
  const counts = db.prepare(`SELECT r.rating, COUNT(*) AS count FROM reviews r
    JOIN completed_sales sale ON sale.id = r.sale_id WHERE sale.seller_id = ? GROUP BY r.rating`).all(sellerId);
  for (const row of counts) summary.rating_counts[row.rating] = row.count;
  const rows = db.prepare(`SELECT r.id, r.rating, r.body, r.created_at, sale.listing_title,
      reviewer.id AS reviewer_id, reviewer.name AS reviewer_name, reviewer.avatar_url AS reviewer_avatar
    FROM reviews r JOIN completed_sales sale ON sale.id = r.sale_id
    JOIN users reviewer ON reviewer.id = sale.buyer_id WHERE sale.seller_id = ?
    ORDER BY r.created_at DESC, r.id DESC LIMIT 10 OFFSET ?`).all(sellerId, (page - 1) * 10);
  return { seller, summary, items: rows.map((row) => ({
    id: row.id, rating: row.rating, body: row.body, created_at: row.created_at, listing_title: row.listing_title,
    reviewer: { id: row.reviewer_id, name: row.reviewer_name, avatar_url: row.reviewer_avatar },
  })), page, has_more: summary.count > page * 10 };
}

// ---------- routes ----------
const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, handler });
};

route('GET', '/api/meta', () => ({ categories: CATEGORIES, cities: CITIES }));

route('GET', '/api/agent/status', () => ({
  serverKeyConfigured: Boolean(aiAgent.getServerApiKey()),
  defaultModel: aiAgent.DEFAULT_MODEL,
  availableModels: aiAgent.AVAILABLE_MODELS,
}));

route('POST', '/api/agent/find', async (req) => {
  rateLimit(req, 20, 60_000);
  const b = await readJson(req);
  if (!b || typeof b !== 'object' || Array.isArray(b)) {
    throw new HttpError(400, 'Please send a JSON request body');
  }
  const viewer = auth.getUserFromToken(bearer(req));
  const apiKey = aiAgent.resolveApiKey(req.headers['x-gemini-api-key'], b.apiKey);
  return aiAgent.runProductFinder({
    message: b.message,
    history: b.history,
    model: b.model,
    apiKey,
    viewerId: viewer ? viewer.id : 0,
  });
});

route('GET', '/api/users/:id/reviews', (_req, p, url) => sellerReviews(p.id, url));

route('POST', '/api/auth/register', async (req) => {
  rateLimit(req);
  const b = await readJson(req);
  const name = str(b.name, 60);
  const email = str(b.email, 120).toLowerCase();
  const password = typeof b.password === 'string' ? b.password : '';
  const city = CITIES.includes(b.city) ? b.city : '';
  if (name.length < 2) throw new HttpError(400, 'Please enter your name');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Please enter a valid email');
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters');
  const phone = cleanPhone(b.phone);
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw new HttpError(409, 'This email is already registered');
  const info = db.prepare('INSERT INTO users (name, email, phone, city, password_hash) VALUES (?, ?, ?, ?, ?)')
    .run(name, email, phone, city, auth.hashPassword(password));
  const token = auth.createSession(Number(info.lastInsertRowid));
  return { status: 201, body: { token, user: auth.getUserFromToken(token) } };
});

route('POST', '/api/auth/login', async (req) => {
  rateLimit(req);
  const b = await readJson(req);
  const email = str(b.email, 120).toLowerCase();
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || typeof b.password !== 'string' || !auth.verifyPassword(b.password, user.password_hash)) {
    throw new HttpError(401, 'Wrong email or password');
  }
  const token = auth.createSession(user.id);
  return { token, user: auth.getUserFromToken(token) };
});

route('POST', '/api/auth/logout', (req) => { auth.destroySession(bearer(req)); return { ok: true }; });

route('GET', '/api/auth/me', (req) => ({ user: requireUser(req) }));

route('PUT', '/api/auth/me', async (req) => {
  const user = requireUser(req);
  const b = await readJson(req);
  const name = str(b.name, 60) || user.name;
  const city = CITIES.includes(b.city) ? b.city : '';
  const phone = cleanPhone(b.phone);
  let avatarUrl = user.avatar_url || '';
  if (b.avatar !== undefined) {
    if (b.avatar === null || b.avatar === '') avatarUrl = '';
    else if (typeof b.avatar === 'string' && b.avatar.startsWith('data:')) avatarUrl = saveDataUrl(b.avatar);
    else if (typeof b.avatar === 'string' && b.avatar === user.avatar_url && /^\/uploads\/[a-f0-9]{24}\.(png|jpg|webp)$/.test(b.avatar)) avatarUrl = b.avatar;
    else throw new HttpError(400, 'Bad avatar image');
  }
  db.prepare('UPDATE users SET name = ?, phone = ?, city = ?, avatar_url = ? WHERE id = ?')
    .run(name, phone, city, avatarUrl || null, user.id);
  if (user.avatar_url && user.avatar_url !== avatarUrl) deleteUploadFiles([user.avatar_url]);
  return { user: auth.getUserFromToken(bearer(req)) };
});

route('GET', '/api/conversations', (req) => {
  const user = requireUser(req);
  const items = conversationRows(user.id);
  return { items, unread_count: items.reduce((total, item) => total + item.unread_count, 0) };
});

route('POST', '/api/conversations', async (req) => {
  const user = requireUser(req);
  const b = await readJson(req);
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new HttpError(400, 'Please choose a listing');
  const listingId = positiveId(b.listing_id, 'Please choose a valid listing', 400);
  const listing = db.prepare("SELECT id, user_id, title, price FROM listings WHERE id = ? AND status = 'active'").get(listingId);
  if (!listing) throw new HttpError(404, 'Listing not found or no longer available');
  if (listing.user_id === user.id) throw new HttpError(403, 'You cannot message yourself');
  const existing = db.prepare('SELECT id FROM conversations WHERE listing_id = ? AND buyer_id = ?').get(listingId, user.id);
  if (existing) return { conversation: conversationRows(user.id, existing.id)[0] };
  const cover = db.prepare('SELECT url FROM images WHERE listing_id = ? ORDER BY position LIMIT 1').get(listingId);
  const result = db.prepare(`INSERT INTO conversations (listing_id, buyer_id, seller_id, listing_title, listing_price, listing_cover)
    VALUES (?, ?, ?, ?, ?, ?)`).run(listing.id, user.id, listing.user_id, listing.title, listing.price, cover?.url || null);
  return { status: 201, body: { conversation: conversationRows(user.id, Number(result.lastInsertRowid))[0] } };
});

route('GET', '/api/conversations/:id', (req, p) => {
  const user = requireUser(req);
  const conversation = participantConversation(p.id, user);
  return { conversation: conversationRows(user.id, conversation.id)[0] };
});

route('POST', '/api/conversations/:id/complete', (req, p) => {
  const user = requireUser(req);
  const conversation = participantConversation(p.id, user);
  if (conversation.seller_id !== user.id) throw new HttpError(403, 'Only the seller can confirm this sale');
  let created = false;
  // All eligibility reads and both writes share one lock, so two buyers cannot win one sale.
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare('SELECT id FROM completed_sales WHERE conversation_id = ?').get(conversation.id);
    if (!existing) {
      const listing = db.prepare('SELECT id, user_id, title FROM listings WHERE id = ?').get(conversation.listing_id);
      if (!listing || listing.user_id !== user.id) throw new HttpError(409, 'The listing is no longer available for sale confirmation');
      if (db.prepare('SELECT 1 FROM completed_sales WHERE listing_id = ?').get(listing.id)) {
        throw new HttpError(409, 'This listing already has a completed sale with another buyer');
      }
      const exchanged = db.prepare(`SELECT
        EXISTS (SELECT 1 FROM messages WHERE conversation_id = ? AND sender_id = ?) AS buyer,
        EXISTS (SELECT 1 FROM messages WHERE conversation_id = ? AND sender_id = ?) AS seller`)
        .get(conversation.id, conversation.buyer_id, conversation.id, conversation.seller_id);
      if (!exchanged.buyer || !exchanged.seller) throw new HttpError(409, 'Both participants must exchange messages before confirming a sale');
      db.prepare(`INSERT INTO completed_sales (conversation_id, listing_id, buyer_id, seller_id, listing_title)
        VALUES (?, ?, ?, ?, ?)`).run(conversation.id, listing.id, conversation.buyer_id, conversation.seller_id, listing.title);
      db.prepare("UPDATE listings SET status = 'sold' WHERE id = ?").run(listing.id);
      db.prepare("UPDATE conversations SET updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE id = ?").run(conversation.id);
      created = true;
    }
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
  const body = { conversation: conversationRows(user.id, conversation.id)[0] };
  return created ? { status: 201, body } : body;
});

route('POST', '/api/conversations/:id/review', async (req, p) => {
  const user = requireUser(req);
  const conversation = participantConversation(p.id, user);
  if (conversation.buyer_id !== user.id) throw new HttpError(403, 'Only the buyer can review the seller');
  const b = await readJson(req);
  if (!b || typeof b !== 'object' || Array.isArray(b) || !Number.isInteger(b.rating) || b.rating < 1 || b.rating > 5
      || typeof b.body !== 'string') throw new HttpError(400, 'Choose a whole-number rating from 1 to 5 and write a review');
  const body = b.body.trim();
  // Count Unicode characters as SQLite length() does (an emoji can use two UTF-16 units).
  const length = Array.from(body).length;
  if (length < 10 || length > 1000 || body.includes('\0')) {
    throw new HttpError(400, 'Review must be between 10 and 1000 characters and contain no null characters');
  }
  let created = false;
  let review;
  db.exec('BEGIN IMMEDIATE');
  try {
    const sale = db.prepare('SELECT id FROM completed_sales WHERE conversation_id = ? AND buyer_id = ? AND seller_id = ?')
      .get(conversation.id, user.id, conversation.seller_id);
    if (!sale) throw new HttpError(409, 'The seller must confirm this sale before you can leave a review');
    const existing = db.prepare('SELECT id, rating, body, created_at FROM reviews WHERE sale_id = ?').get(sale.id);
    if (existing) {
      if (existing.rating !== b.rating || existing.body !== body) throw new HttpError(409, 'You have already reviewed this sale');
      review = existing;
    } else {
      const result = db.prepare('INSERT INTO reviews (sale_id, rating, body) VALUES (?, ?, ?)').run(sale.id, b.rating, body);
      review = db.prepare('SELECT id, rating, body, created_at FROM reviews WHERE id = ?').get(Number(result.lastInsertRowid));
      created = true;
    }
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
  const result = { review, conversation: conversationRows(user.id, conversation.id)[0] };
  return created ? { status: 201, body: result } : result;
});

route('GET', '/api/conversations/:id/messages', (req, p, url) => {
  const user = requireUser(req);
  const conversation = participantConversation(p.id, user);
  const params = url.searchParams;
  if (params.has('before') && params.has('after')) throw new HttpError(400, 'Use either before or after');
  const after = params.has('after');
  const cursorName = after ? 'after' : 'before';
  const hasCursor = params.has(cursorName);
  const cursor = hasCursor ? positiveId(params.get(cursorName), 'Invalid message cursor', 400) : null;
  if (hasCursor && !db.prepare('SELECT 1 FROM messages WHERE conversation_id = ? AND id = ?').get(conversation.id, cursor)) {
    throw new HttpError(400, 'Invalid message cursor');
  }
  const limit = after ? 100 : 50;
  const items = db.prepare(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE conversation_id = ?
    ${hasCursor ? `AND id ${after ? '>' : '<'} ?` : ''} ORDER BY id ${after ? 'ASC' : 'DESC'} LIMIT ?`)
    .all(conversation.id, ...(hasCursor ? [cursor] : []), limit + 1);
  const hasMore = items.length > limit;
  if (hasMore) items.pop();
  if (!after) items.reverse();
  return { items, has_more: hasMore };
});

route('POST', '/api/conversations/:id/messages', async (req, p) => {
  const user = requireUser(req);
  const b = await readJson(req);
  const conversation = participantConversation(p.id, user);
  if (!b || typeof b !== 'object' || Array.isArray(b) || typeof b.body !== 'string') {
    throw new HttpError(400, 'Message must contain text');
  }
  const body = b.body.trim();
  if (!body || body.length > 2000 || body.includes('\0')) throw new HttpError(400, 'Message must be between 1 and 2000 characters and contain no null characters');
  if (typeof b.client_id !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(b.client_id)) {
    throw new HttpError(400, 'A valid message client_id is required');
  }
  const existing = db.prepare(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE conversation_id = ? AND sender_id = ? AND client_id = ?`)
    .get(conversation.id, user.id, b.client_id);
  if (existing) {
    if (existing.body !== body) throw new HttpError(409, 'This message ID was already used for different text');
    return { message: existing };
  }
  db.exec('BEGIN');
  try {
    const result = db.prepare('INSERT INTO messages (conversation_id, sender_id, body, client_id) VALUES (?, ?, ?, ?)')
      .run(conversation.id, user.id, body, b.client_id);
    db.prepare("UPDATE conversations SET updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE id = ?").run(conversation.id);
    const message = db.prepare(`SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id = ?`).get(Number(result.lastInsertRowid));
    db.exec('COMMIT');
    return { status: 201, body: { message } };
  } catch (err) { db.exec('ROLLBACK'); throw err; }
});

route('POST', '/api/conversations/:id/read', async (req, p) => {
  const user = requireUser(req);
  const b = await readJson(req);
  const conversation = participantConversation(p.id, user);
  if (!b || typeof b !== 'object' || Array.isArray(b) || b.message_id === undefined) {
    throw new HttpError(400, 'Please supply the last displayed message ID');
  }
  const id = b.message_id === 0 ? 0 : positiveId(b.message_id, 'Invalid message ID', 400);
  if (id && !db.prepare('SELECT 1 FROM messages WHERE conversation_id = ? AND id = ?').get(conversation.id, id)) {
    throw new HttpError(400, 'Message does not belong to this conversation');
  }
  const column = conversation.buyer_id === user.id ? 'buyer_read_id' : 'seller_read_id';
  db.prepare(`UPDATE conversations SET ${column} = MAX(${column}, ?) WHERE id = ?`).run(id, conversation.id);
  return { ok: true };
});

route('GET', '/api/listings', (req, _p, url) => listListings(url, auth.getUserFromToken(bearer(req))));

route('GET', '/api/discovery', (req, _p, url) => discoveryListings(url, auth.getUserFromToken(bearer(req))));

route('POST', '/api/discovery/:id/reaction', async (req, p) => {
  const user = requireUser(req);
  const b = await readJson(req);
  if (!b || (b.reaction !== 'like' && b.reaction !== 'pass')) throw new HttpError(400, 'Reaction must be like or pass');
  const id = Number(p.id);
  if (!Number.isSafeInteger(id) || id < 1) throw new HttpError(404, 'Listing not found');
  const listing = db.prepare("SELECT user_id FROM listings WHERE id = ? AND status = 'active' AND listing_type != 'wanted'").get(id);
  if (!listing) throw new HttpError(404, 'Listing not found');
  if (listing.user_id === user.id) throw new HttpError(403, 'You cannot react to your own listing');
  db.exec('BEGIN');
  try {
    db.prepare(`INSERT INTO discovery_reactions (user_id, listing_id, reaction) VALUES (?, ?, ?)
      ON CONFLICT(user_id, listing_id) DO UPDATE SET reaction = excluded.reaction`).run(user.id, id, b.reaction);
    if (b.reaction === 'like') db.prepare('INSERT OR IGNORE INTO favorites (user_id, listing_id) VALUES (?, ?)').run(user.id, id);
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
  return { ok: true, reaction: b.reaction, favorited: !!db.prepare('SELECT 1 FROM favorites WHERE user_id = ? AND listing_id = ?').get(user.id, id) };
});

route('GET', '/api/listings/:id', (req, p) => {
  const viewer = auth.getUserFromToken(bearer(req));
  const l = getListing(Number(p.id), viewer);
  if (!viewer || viewer.id !== l.user_id) db.prepare('UPDATE listings SET views = views + 1 WHERE id = ?').run(l.id);
  return l;
});

route('POST', '/api/listings', async (req) => {
  const user = requireUser(req);
  const b = await readJson(req);
  const v = validateListing(b);
  const urls = resolveImages(b.images);
  const info = db.prepare(`INSERT INTO listings (user_id, title, description, search_text, price, category, city, condition, listing_type, subject, course, negotiable)
                           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(user.id, v.title, v.description, [v.title, v.description, v.subject, v.course].filter(Boolean).join(' ').toLowerCase(), v.price, v.category, v.city, v.condition, v.listingType, v.subject, v.course, v.negotiable);
  const id = Number(info.lastInsertRowid);
  insertImages(id, urls);
  return { status: 201, body: getListing(id, user) };
});

route('PUT', '/api/listings/:id', async (req, p) => {
  const user = requireUser(req);
  const id = Number(p.id);
  const existing = ownedListing(id, user);
  const b = await readJson(req);
  const v = validateListing(b, existing);
  const newUrls = resolveImages(b.images);
  const oldUrls = db.prepare('SELECT url FROM images WHERE listing_id = ?').all(id).map((i) => i.url);
  db.prepare(`UPDATE listings SET title=?, description=?, search_text=?, price=?, category=?, city=?, condition=?, listing_type=?, subject=?, course=?, negotiable=? WHERE id=?`)
    .run(v.title, v.description, [v.title, v.description, v.subject, v.course].filter(Boolean).join(' ').toLowerCase(), v.price, v.category, v.city, v.condition, v.listingType, v.subject, v.course, v.negotiable, id);
  db.prepare('DELETE FROM images WHERE listing_id = ?').run(id);
  insertImages(id, newUrls);
  deleteUploadFiles(oldUrls.filter((u) => !newUrls.includes(u)));
  return getListing(id, user);
});

route('PATCH', '/api/listings/:id/status', async (req, p) => {
  const user = requireUser(req);
  const id = Number(p.id);
  ownedListing(id, user);
  const b = await readJson(req);
  if (!['active', 'reserved', 'sold'].includes(b.status)) throw new HttpError(400, 'Status must be active, reserved or sold');
  if (b.status !== 'sold' && db.prepare('SELECT 1 FROM completed_sales WHERE listing_id = ?').get(id)) {
    throw new HttpError(409, 'This listing has a confirmed sale and cannot be reopened. Create a new listing to sell another item.');
  }
  db.prepare('UPDATE listings SET status = ? WHERE id = ?').run(b.status, id);
  return getListing(id, user);
});

route('DELETE', '/api/listings/:id', (req, p) => {
  const user = requireUser(req);
  const id = Number(p.id);
  ownedListing(id, user);
  const urls = db.prepare('SELECT url FROM images WHERE listing_id = ?').all(id).map((i) => i.url);
  // Keep the current title, price and cover in existing chats before the FK becomes NULL.
  db.prepare(`UPDATE conversations SET listing_title = (SELECT title FROM listings WHERE id = ?),
    listing_price = (SELECT price FROM listings WHERE id = ?),
    listing_cover = (SELECT url FROM images WHERE listing_id = ? ORDER BY position LIMIT 1)
    WHERE listing_id = ?`).run(id, id, id, id);
  db.prepare('DELETE FROM listings WHERE id = ?').run(id);
  deleteUploadFiles(urls);
  return { ok: true };
});

route('POST', '/api/listings/:id/favorite', (req, p) => {
  const user = requireUser(req);
  const id = Number(p.id);
  if (!db.prepare('SELECT 1 FROM listings WHERE id = ?').get(id)) throw new HttpError(404, 'Listing not found');
  db.prepare('INSERT OR IGNORE INTO favorites (user_id, listing_id) VALUES (?, ?)').run(user.id, id);
  return { favorited: true };
});

route('DELETE', '/api/listings/:id/favorite', (req, p) => {
  const user = requireUser(req);
  db.prepare('DELETE FROM favorites WHERE user_id = ? AND listing_id = ?').run(user.id, Number(p.id));
  return { favorited: false };
});

// ---------- static files ----------
function serveFile(res, baseDir, rel, { spaFallback = false } = {}) {
  let file = path.normalize(path.join(baseDir, rel));
  if (!file.startsWith(baseDir + path.sep) && file !== baseDir) { res.writeHead(403); return res.end('Forbidden'); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      if (!spaFallback) { res.writeHead(404); return res.end('Not found'); }
      file = path.join(baseDir, 'index.html');
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': baseDir === UPLOAD_DIR ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    fs.createReadStream(file).pipe(res);
  });
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);

  try {
    if (pathname.startsWith('/api/')) {
      const r = routes.find((x) => x.method === req.method && x.re.test(pathname));
      if (!r) {
        const pathMatch = routes.some((x) => x.re.test(pathname));
        throw new HttpError(pathMatch ? 405 : 404, pathMatch ? 'Method not allowed' : 'Unknown API endpoint');
      }
      const m = r.re.exec(pathname);
      const params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]));
      const out = await r.handler(req, params, url);
      if (out && out.status && out.body) return send(res, out.status, out.body);
      return send(res, 200, out);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    if (pathname.startsWith('/uploads/')) return serveFile(res, UPLOAD_DIR, pathname.slice('/uploads/'.length));
    if (!fs.existsSync(path.join(PUBLIC_DIR, 'index.html'))) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('The frontend is not built yet. Run "npm run build" (or "npm run dev" and open http://localhost:5173).');
    }
    return serveFile(res, PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname.slice(1), { spaFallback: !path.extname(pathname) });
  } catch (e) {
    if (e instanceof HttpError || e instanceof aiAgent.AgentError) return send(res, e.status, { error: e.message });
    console.error(e);
    return send(res, 500, { error: 'Something went wrong on our side' });
  }
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`SduSell running at http://localhost:${PORT}`));
}

module.exports = { server };
