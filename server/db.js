// SQLite database (Node's built-in node:sqlite, no npm packages needed)
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

const DATA_DIR = process.env.SDUSELL_DATA || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'sdusell.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone         TEXT,
  avatar_url    TEXT,
  city          TEXT,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS listings (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  search_text TEXT NOT NULL DEFAULT '',        -- lowercased title+description (JS lowercasing handles Cyrillic; SQLite LIKE does not)
  price       INTEGER NOT NULL DEFAULT 0,      -- in tenge (KZT)
  category    TEXT NOT NULL,
  city        TEXT NOT NULL,
  condition   TEXT NOT NULL DEFAULT 'used',    -- new | used
  listing_type TEXT NOT NULL DEFAULT 'sell',   -- sell | exchange | free | wanted
  subject     TEXT,
  course      TEXT,
  negotiable  INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT 'active',  -- active | reserved | sold
  views       INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS images (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  url        TEXT NOT NULL,
  position   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS favorites (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, listing_id)
);

CREATE TABLE IF NOT EXISTS discovery_reactions (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_id INTEGER NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  reaction   TEXT NOT NULL CHECK (reaction IN ('like', 'pass')),
  PRIMARY KEY (user_id, listing_id)
);

CREATE TABLE IF NOT EXISTS conversations (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  listing_id     INTEGER REFERENCES listings(id) ON DELETE SET NULL,
  buyer_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seller_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_title  TEXT NOT NULL,
  listing_price  INTEGER NOT NULL,
  listing_cover  TEXT,
  buyer_read_id  INTEGER NOT NULL DEFAULT 0,
  seller_read_id INTEGER NOT NULL DEFAULT 0,
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
  UNIQUE (listing_id, buyer_id),
  CHECK (buyer_id != seller_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body            TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  client_id       TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
  UNIQUE (conversation_id, sender_id, client_id)
);

-- A sale records the buyer selected by the seller, independently of the listing status.
-- Snapshots and SET NULL preserve reputation after a listing is removed.
CREATE TABLE IF NOT EXISTS completed_sales (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL UNIQUE REFERENCES conversations(id) ON DELETE CASCADE,
  listing_id      INTEGER UNIQUE REFERENCES listings(id) ON DELETE SET NULL,
  buyer_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seller_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  listing_title   TEXT NOT NULL,
  completed_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now')),
  CHECK (buyer_id != seller_id)
);

CREATE TABLE IF NOT EXISTS reviews (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id    INTEGER NOT NULL UNIQUE REFERENCES completed_sales(id) ON DELETE CASCADE,
  rating     INTEGER NOT NULL CHECK (typeof(rating) = 'integer' AND rating BETWEEN 1 AND 5),
  body       TEXT NOT NULL CHECK (length(body) BETWEEN 10 AND 1000),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_listings_category ON listings(category);
CREATE INDEX IF NOT EXISTS idx_listings_city     ON listings(city);
CREATE INDEX IF NOT EXISTS idx_listings_user     ON listings(user_id);
CREATE INDEX IF NOT EXISTS idx_images_listing    ON images(listing_id);
CREATE INDEX IF NOT EXISTS idx_conversations_buyer ON conversations(buyer_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_conversations_seller ON conversations(seller_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, id);
CREATE INDEX IF NOT EXISTS idx_completed_sales_seller ON completed_sales(seller_id, id);
`);

// CREATE TABLE IF NOT EXISTS does not add columns to databases created by older versions.
// Add optional fields in place and preserve existing user data.
const listingColumns = new Set(db.prepare('PRAGMA table_info(listings)').all().map((column) => column.name));
if (!listingColumns.has('listing_type')) db.exec("ALTER TABLE listings ADD COLUMN listing_type TEXT NOT NULL DEFAULT 'sell'");
if (!listingColumns.has('subject')) db.exec('ALTER TABLE listings ADD COLUMN subject TEXT');
if (!listingColumns.has('course')) db.exec('ALTER TABLE listings ADD COLUMN course TEXT');
const userColumns = new Set(db.prepare('PRAGMA table_info(users)').all().map((column) => column.name));
if (!userColumns.has('avatar_url')) db.exec('ALTER TABLE users ADD COLUMN avatar_url TEXT');

const CATEGORIES = [
  'Electronics', 'Transport', 'Fashion', 'Home & Garden',
  'Kids', 'Sports & Hobbies', 'Books & Study', 'Services', 'Other',
];

const CITIES = [
  'Almaty', 'Astana', 'Shymkent', 'Karaganda', 'Aktobe', 'Taraz', 'Pavlodar',
  'Oskemen', 'Semey', 'Atyrau', 'Kostanay', 'Kyzylorda', 'Oral', 'Petropavl',
  'Aktau', 'Temirtau', 'Turkistan', 'Kokshetau', 'Taldykorgan', 'Ekibastuz',
  'Kaskelen',
];

const LISTING_TYPES = ['sell', 'exchange', 'free', 'wanted'];

module.exports = { db, DATA_DIR, CATEGORIES, CITIES, LISTING_TYPES };
